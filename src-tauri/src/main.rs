#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[tauri::command]
fn check_setup() -> &'static str {
    "Desktop check passed"
}

#[cfg(feature = "native-smoke")]
#[tauri::command]
fn finish_smoke(app: tauri::AppHandle) {
    println!("NATIVE_SMOKE_PASSED");
    app.exit(0);
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(feature = "native-smoke")]
    let builder = builder
        .invoke_handler(tauri::generate_handler![check_setup, finish_smoke])
        .on_page_load(|window, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                window.eval(r#"
                    const check = setInterval(() => {
                        const button = document.querySelector("button");
                        if (!button) return;
                        clearInterval(check);
                        button.click();
                        const verify = setInterval(async () => {
                            if (document.querySelector('[role="status"]')?.textContent === 'Desktop check passed') {
                                clearInterval(verify);
                                document.title = "Native smoke passed";
                                await window.__TAURI_INTERNALS__.invoke("finish_smoke");
                            }
                        }, 100);
                    }, 100);
                "#).expect("inject native smoke check");
            }
        });
    #[cfg(not(feature = "native-smoke"))]
    let builder = builder.invoke_handler(tauri::generate_handler![check_setup]);

    builder
        .run(tauri::generate_context!())
        .expect("run desktop");
}

#[test]
fn setup_command_returns_desktop_status() {
    assert_eq!(check_setup(), "Desktop check passed");
}
