use super::*;
use std::time::Instant;
fn setup(dir: &Path) -> Result<(Shared, ContextState)> {
    let s = Shared::default();
    let lib = library::create(dir, "Catalog")?;
    lib.db.execute_batch("INSERT INTO folders(id,name) VALUES(1,'Studio');INSERT INTO collections(id,name) VALUES(1,'Picks');")?;
    *s.active.lock().unwrap() = Some(lib);
    let ctx = ContextState {
        state: Arc::downgrade(&s),
        session: 0,
        app: None,
    };
    Ok((s, ctx))
}
fn count(s: &State) -> usize {
    s.with(0, |l| {
        Ok(l.db.query_row("SELECT count(*) FROM assets", [], |r| r.get(0))?)
    })
    .unwrap()
}
fn png(dir: &Path) -> Result<Vec<u8>> {
    let p = share::encode(
        arboard::ImageData {
            width: 1,
            height: 1,
            bytes: vec![5, 86, 254, 255].into(),
        },
        dir,
    )?;
    Ok(fs::read(&p[0])?)
}
#[test]
fn capture_attribution_and_outgoing_copy() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let d = tmp.path();
    let (s, ctx) = setup(d)?;
    let p = d.join("item.req");
    let bytes = png(d)?;
    let msg = json!({"v":1,"session":"test","capture":{"name":"../Study","mime":"image/png","size":bytes.len(),"source":"https://example.org/story?token=secret#id","direct":"https://user:pass@example.org/private","title":"Study","description":"Image","tags":"Red, Blue, RED","folder":1,"collection":1}});
    wire::publish(&p, &msg)?;
    let live = AtomicBool::new(true);
    fs::write(p.with_extension("data"), [2; 4])?;
    assert!(browser::process(&ctx, "test", &p, &live).is_err());
    fs::write(p.with_extension("data"), vec![9; bytes.len()])?;
    assert!(browser::process(&ctx, "test", &p, &live).is_err());
    for duplicate in [false, true] {
        fs::write(p.with_extension("data"), &bytes)?;
        assert!(browser::process(&ctx, "old", &p, &live).is_err());
        assert_eq!(
            browser::process(&ctx, "test", &p, &live)?["duplicate"],
            duplicate
        );
    }
    assert_eq!(count(&s), 1);
    let path=s.with(0,|l|{
 let (source,desc):(String,String)=l.db.query_row("SELECT source,description FROM metadata",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
 assert_eq!(source,"https://example.org/story");
 assert_eq!(desc,"Image\nStudy\nexample.org");
 assert!(l.db.prepare("SELECT 1 FROM search WHERE search MATCH 'Blue Study'")?.exists([])?);
 assert!(l.db.prepare("SELECT 1 FROM assets a JOIN asset_collections c ON a.id=c.asset WHERE folder=1 AND collection=1 AND name='Study.png'")?.exists([])?);
 assert_eq!(l.info(0)?.counts["untagged"],0);
 crate::storage::managed(&l.root,&l.db,1)
 })?;
    let (_dir, staged) = share::prepare(
        &s,
        0,
        organization::Request {
            action: "drag".into(),
            ids: vec![1],
            ..Default::default()
        },
    )?
    .unwrap();
    assert_ne!(path, staged[0]);
    assert_eq!(fs::read(&staged[0])?, bytes);
    fs::remove_file(&staged[0])?;
    assert_eq!(fs::read(path)?, bytes);
    Ok(())
}
#[test]
fn watch_burst() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let (s, ctx) = setup(tmp.path())?;
    let dir = tmp.path().join("Inbox");
    fs::create_dir(&dir)?;
    let dir = dir.canonicalize()?;
    let bytes = png(tmp.path())?;
    let worker = watch::start(
        ctx,
        Rule {
            dir: dir.clone(),
            since: 0,
            enabled: true,
            options: Options {
                include: "png, jpg".into(),
                exclude: "jpg".into(),
                recursive: true,
                ..Default::default()
            },
        },
    );
    fs::write(dir.join("partial.png.part"), &bytes)?;
    fs::write(dir.join(".hidden.png"), &bytes)?;
    let p = dir.join("study.png");
    fs::write(&p, &bytes[..8])?;
    thread::sleep(Duration::from_millis(400));
    for _ in 0..32 {
        fs::write(&p, &bytes)?;
    }
    let start = Instant::now();
    while count(&s) == 0 && start.elapsed().as_secs() < 10 {
        thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(count(&s), 1);
    assert_eq!(fs::read(p)?, bytes);
    assert!(!s
        .integrations
        .log
        .lock()
        .unwrap()
        .iter()
        .any(|l| l.contains("1 skipped")));
    drop(worker);
    Ok(())
}
// Explicit opt-in for the real browser harness. Never touches a user's profile.
#[test]
fn browser_fixture() -> Result<()> {
    let Some(home) = std::env::var_os("DAM_EXTENSION_FIXTURE") else {
        return Ok(());
    };
    let dir = PathBuf::from(home);
    assert_eq!(dirs::home_dir().unwrap(), dir);
    assert!(dir.join(".isolated").is_file());
    let (s, ctx) = setup(&dir)?;
    let _bridge = browser::start(ctx.clone())?;
    let inbox = dir.join("Inbox");
    fs::create_dir(&inbox)?;
    let _watch = watch::start(
        ctx,
        Rule {
            dir: inbox.canonicalize()?,
            since: 0,
            enabled: true,
            options: Options::default(),
        },
    );
    fs::write(dir.join("ready"), "")?;
    let t = Instant::now();
    while !dir.join("stop").exists() {
        ensure!(t.elapsed().as_secs() < 600, "Timed out");
        thread::sleep(Duration::from_millis(100));
    }
    println!("Imported {}", count(&s));
    Ok(())
}
