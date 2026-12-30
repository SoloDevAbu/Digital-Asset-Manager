// Linux-only diagnostic. See docs/ai-media-control.md. A bare WebKitGTK
// view reads the generated MP4 directly, bypassing Tauri and the app.
#include <webkit2/webkit2.h>
#include <string.h>

static int status = 2;

// Match the large playback probe in preview-check.js. Keep observing a
// missed seek for five seconds without moving the four-second deadline.
static const char page[] =
    "<!doctype html><style>body{margin:0;background:black}"
    "video{width:100vw;height:100vh}</style>"
    "<video muted playsinline preload='metadata' src='%s'></video>"
    "<script>(async()=>{"
    "const m=document.querySelector('video'), log={};"
    "const now=()=>performance.now(), sleep=ms=>new Promise(r=>setTimeout(r,ms));"
    "async function until(test,ms){"
    "  const t=now();"
    "  while(!test() && now()-t<ms) await sleep(5);"
    "  return !!test();"
    "}"
    "try {"
    "  const start=now();"
    "  m.muted=true;"
    "  await Promise.race([m.play(),sleep(8000)]);"
    "  if(!await until(()=>m.currentTime>0.55,3200)) throw Error('No playback');"
    "  log.playMs=Math.round(now()-start);"
    "  log.size=[m.videoWidth,m.videoHeight];"
    "  await sleep(1250);"
    "  log.before=m.currentTime;"
    "  log.target=m.duration*%s;"
    "  const t=now(), elapsed=()=>Math.round(now()-t);"
    "  m.onseeked=()=>{log.seekedMs=elapsed()};"
    "  m.currentTime=log.target;"
    "  const advanced=()=>!m.seeking && m.currentTime>=log.target+0.04;"
    "  log.seek=await until(advanced,4000);"
    "  log.checkMs=elapsed();"
    "  log.position=m.currentTime;"
    "  log.seeking=m.seeking;"
    "  if(log.seek || await until(advanced,5000)) log.advancedMs=elapsed();"
    "  const q=m.getVideoPlaybackQuality?.();"
    "  log.frames=[q?.totalVideoFrames,q?.droppedVideoFrames];"
    "} catch(e){log.error=String(e);log.mediaError=m.error?.code}"
    "m.pause();m.removeAttribute('src');m.load();"
    "document.title=(log.seek&&!log.error?'PASS ':'FAIL ')+JSON.stringify(log);"
    "})()</script>";

static void title_changed(WebKitWebView *view, GParamSpec *spec, gpointer data) {
    (void)spec;
    (void)data;
    const char *title = webkit_web_view_get_title(view);
    if (title && (g_str_has_prefix(title, "PASS ") || g_str_has_prefix(title, "FAIL "))) {
        status = g_str_has_prefix(title, "PASS ") ? 0 : 1;
        g_print("%s\n", title + 5);
        gtk_main_quit();
    }
}

static gboolean timeout(gpointer data) {
    (void)data;
    g_printerr("WebKit control timed out\n");
    gtk_main_quit();
    return G_SOURCE_REMOVE;
}

int main(int argc, char **argv) {
    if ((argc != 2 && argc != 3) || (argc == 3 && strcmp(argv[2], "--near-keyframe"))) {
        g_printerr("Usage: %s /path/to/Cinema2160.mp4 [--near-keyframe]\n", argv[0]);
        return 2;
    }
    g_autofree char *path = g_canonicalize_filename(argv[1], NULL);
    g_autofree char *name = g_path_get_basename(path);
    if ((strcmp(name, "Cinema2160.mp4") && strcmp(name, "Cinema1080.mp4")) ||
        !g_file_test(path, G_FILE_TEST_IS_REGULAR)) {
        g_printerr("Expected a generated Cinema2160.mp4 or Cinema1080.mp4\n");
        return 2;
    }
    g_autofree char *uri = g_filename_to_uri(path, NULL, NULL);
    if (!uri) return 2;
    g_autofree char *html = g_strdup_printf(page, name, argc == 3 ? "0.75" : "0.6");
    gtk_init(NULL, NULL);
    GtkWidget *window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_default_size(GTK_WINDOW(window), 1380, 890);
    WebKitWebContext *context = webkit_web_context_new_ephemeral();
    GtkWidget *view = webkit_web_view_new_with_context(context);
    gtk_container_add(GTK_CONTAINER(window), view);
    g_signal_connect(view, "notify::title", G_CALLBACK(title_changed), NULL);
    gtk_widget_show_all(window);
    webkit_web_view_load_html(WEBKIT_WEB_VIEW(view), html, uri);
    g_timeout_add_seconds(30, timeout, NULL);
    gtk_main();
    gtk_widget_destroy(window);
    g_object_unref(context);
    return status;
}
