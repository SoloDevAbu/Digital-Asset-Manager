//! The renderer never supplies a filesystem path. Only publish a verified,
//! fully written temporary file in the chosen directory, without replacement.
use super::*;
use crate::{import::Control, operations, review, storage};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tempfile::NamedTempFile;

pub(crate) fn destination(path: &Path, root: &Path) -> Result<PathBuf> {
    storage::folder(path)?;
    let dir = path.canonicalize()?;
    ensure!(
        !dir.starts_with(root.canonicalize()?),
        "Choose a destination outside the library"
    );
    for p in dir.ancestors() {
        ensure!(
            !p.join(storage::BACKUP_MARKER).try_exists()?
                && !p.join("library.json").try_exists()?
                && !p.join("database/catalog.sqlite").try_exists()?,
            "Cannot export inside a library"
        );
    }
    Ok(dir)
}
fn subfolder(db: &Connection, base: &Path, id: i64) -> Result<PathBuf> {
    let mut path = base.to_owned();
    let mut stmt=db.prepare_cached("WITH RECURSIVE tree(id,name,parent,n) AS (SELECT f.id,f.name,f.parent,1 FROM assets a JOIN folders f ON f.id=a.folder WHERE a.id=? UNION ALL SELECT f.id,f.name,f.parent,t.n+1 FROM tree t JOIN folders f ON f.id=t.parent WHERE n<65) SELECT name,n FROM tree ORDER BY n DESC")?;
    let mut rows = stmt.query([id])?;
    while let Some(row) = rows.next()? {
        ensure!(row.get::<_, i64>(1)? <= 64, "Folder hierarchy too deep");
        let name: String = row.get(0)?;
        batch::portable(&name)?;
        path.push(name);
        if !path.try_exists()? {
            fs::create_dir(&path)?
        }
        storage::folder(&path)?;
        ensure!(
            path.canonicalize()?.starts_with(base)
                && !path.join(storage::BACKUP_MARKER).try_exists()?
                && !path.join("library.json").try_exists()?
                && !path.join("database/catalog.sqlite").try_exists()?,
            "Unsafe folder"
        );
    }
    Ok(path)
}
pub(crate) fn available(dir: &Path, name: &str, number: bool) -> Result<Option<PathBuf>> {
    batch::portable(name)?;
    let (stem, ext) = name.rsplit_once('.').context("Missing extension")?;
    for i in 1..=10000 {
        let file = if i == 1 {
            name.to_string()
        } else {
            format!("{stem} ({i}).{ext}")
        };
        batch::portable(&file)?;
        let candidate = dir.join(&file);
        ensure!(
            candidate.as_os_str().len() <= 1000
                && (!cfg!(windows) || candidate.to_string_lossy().encode_utf16().count() < 260),
            "Destination path too long"
        );
        if !storage::linked(&candidate) && !candidate.try_exists()? {
            return Ok(Some(candidate));
        }
        if !number {
            return Ok(None);
        }
    }
    anyhow::bail!("Too many filename collisions")
}
pub(crate) fn room(bytes: u64, space: u64) -> Result<()> {
    ensure!(bytes <= space, "Not enough free space");
    Ok(())
}
pub(crate) fn copy(src: &Path, target: &Path, key: &str, c: &Control) -> Result<()> {
    let dir = target.parent().context("Missing destination")?;
    storage::folder(dir)?;
    let mut tmp = NamedTempFile::new_in(dir)?;
    let mut input = fs::File::open(src)?;
    let mut buf = [0u8; 65536];
    loop {
        c.check()?;
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        tmp.write_all(&buf[..n])?;
    }
    tmp.as_file().sync_all()?;
    ensure!(
        review::digest(tmp.path(), c)? == key,
        "Integrity check failed"
    );
    c.check()?;
    tmp.persist_noclobber(target)
        .context("Destination changed")?;
    Ok(())
}
fn csv(s: &str) -> String {
    let guard =
        if s.trim_start().starts_with(['+', '-', '=', '@']) || s.starts_with(['\t', '\r', '\n']) {
            "'"
        } else {
            ""
        };
    format!("\"{guard}{}\"", s.replace('"', "\"\""))
}
const COLUMNS: [&str; 8] = [
    "file", "name", "sha256", "bytes", "width", "height", "author", "license",
];
fn run(
    db: &Connection,
    root: &Path,
    dir: &Path,
    r: &Request,
    c: &Control,
    progress: impl Fn(usize),
) -> Result<Value> {
    let dir = destination(dir, root)?;
    let data = &r.data;
    let number = data["conflict"] == "number";
    let manifest = data["manifest"].as_str().unwrap_or("none");
    ensure!(
        matches!(manifest, "none" | "csv" | "json"),
        "Unsupported manifest"
    );
    let retry = data["retry"].as_array();
    if let Some(failed) = retry {
        db.execute(
            "DELETE FROM planned WHERE asset NOT IN (SELECT value FROM json_each(?))",
            [serde_json::to_string(failed)?],
        )?;
    }
    let (total,bytes):(usize,u64)=db.query_row("SELECT count(*),coalesce(sum(a.bytes),0) FROM planned p CROSS JOIN assets a ON a.id=p.asset",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
    room(bytes, fs2::available_space(&dir)?)?;
    let mut output = if manifest == "none" {
        None
    } else {
        let mut f = NamedTempFile::new_in(&dir)?;
        if manifest == "csv" {
            writeln!(f, "{}", COLUMNS.join(","))?
        } else {
            write!(f, "[")?
        }
        Some(f)
    };
    let mut stmt=db.prepare("SELECT a.id,p.new,m.digest,a.name,a.bytes,a.width,a.height,coalesce(au.value,''),coalesce(li.value,''),m.ext FROM planned p CROSS JOIN assets a ON a.id=p.asset LEFT JOIN managed m ON m.asset=a.id LEFT JOIN properties au ON au.asset=a.id AND au.key='author' LEFT JOIN properties li ON li.asset=a.id AND li.key='license' ORDER BY p.pos")?;
    let mut rows = stmt.query([])?;
    let (mut done, mut skipped, mut written) = (0, 0, 0);
    let mut failed = vec![];
    let mut error = String::new();
    let mut last = std::time::Instant::now();
    while let Some(row) = rows.next()? {
        if c.check().is_err() {
            break;
        }
        let id = row.get(0)?;
        let result = (|| -> Result<Option<[String; 8]>> {
            let name: String = row.get(1)?;
            let key = row
                .get::<_, Option<String>>(2)?
                .context("No managed original")?;
            let ext: String = row.get(9)?;
            ensure!(
                name.rsplit_once('.')
                    .is_some_and(|(_, e)| e.eq_ignore_ascii_case(&ext)),
                "Original extension mismatch"
            );
            let folder = if data["folders"] == true {
                subfolder(db, &dir, id)?
            } else {
                dir.clone()
            };
            let Some(target) = available(&folder, &name, number)? else {
                return Ok(None);
            };
            let src = storage::managed(root, db, id)?;
            let file = target
                .strip_prefix(&dir)?
                .to_string_lossy()
                .replace('\\', "/");
            let values = [
                file,
                row.get(3)?,
                key.clone(),
                row.get::<_, i64>(4)?.to_string(),
                row.get::<_, i64>(5)?.to_string(),
                row.get::<_, i64>(6)?.to_string(),
                row.get(7)?,
                row.get(8)?,
            ];
            copy(&src, &target, &key, c)?;
            Ok(Some(values))
        })();
        match result {
            Ok(Some(values)) => {
                if let Some(f) = &mut output {
                    if manifest == "csv" {
                        writeln!(
                            f,
                            "{}",
                            values.iter().map(|s| csv(s)).collect::<Vec<_>>().join(",")
                        )?
                    } else {
                        if written > 0 {
                            write!(f, ",")?
                        }
                        let record = COLUMNS
                            .into_iter()
                            .zip(values)
                            .collect::<std::collections::BTreeMap<_, _>>();
                        serde_json::to_writer(f, &record)?;
                    }
                }
                written += 1
            }
            Ok(None) => skipped += 1,
            Err(e) => {
                if c.check().is_err() {
                    break;
                }
                if error.is_empty() {
                    error = format!("{} · {e}", row.get::<_, String>(3)?)
                }
                failed.push(id);
            }
        }
        done += 1;
        if last.elapsed().as_millis() >= 120 {
            progress(done);
            last = std::time::Instant::now()
        }
    }
    let cancelled = done < total;
    if cancelled {
        let mut remaining =
            db.prepare("SELECT asset FROM planned ORDER BY pos LIMIT -1 OFFSET ?")?;
        for id in remaining.query_map([done], |r| r.get::<_, i64>(0))? {
            failed.push(id?)
        }
    }
    let mut file = None;
    if let Some(mut f) = output {
        if manifest == "json" {
            write!(f, "]")?
        }
        f.as_file().sync_all()?;
        let path = available(&dir, &format!("manifest.{manifest}"), true)?
            .context("Manifest name taken")?;
        f.persist_noclobber(&path)?;
        file = path.file_name().map(|s| s.to_string_lossy().into_owned());
    }
    Ok(
        json!({"written":written,"failed":failed,"skipped":skipped,"error":error,"cancelled":cancelled,"file":file}),
    )
}
#[tauri::command]
pub async fn export_assets(
    state: tauri::State<'_, Shared>,
    session: u64,
    mut request: Request,
    progress: Channel<usize>,
) -> Reply<Value> {
    job(&state, move |s| {
        let c = Arc::new(Control::default());
        let (root, _lease) = operations::reserve(s, session, c.clone())?;
        let Some(dir) = rfd::FileDialog::new()
            .set_title("Export originals")
            .pick_folder()
        else {
            return Ok(Value::Null);
        };
        let (ids, rev) = s.with(session, |lib| request.resolve(lib))?;
        let db = library::writer(&root)?;
        let tx = db.unchecked_transaction()?;
        let revision: i64 = tx.query_row("SELECT revision FROM sequence", [], |r| r.get(0))?;
        ensure!(
            request.expected == Some(revision) && rev.is_none_or(|v| v == revision),
            "Preview changed. Select again."
        );
        let plan = batch::plan(&tx, &request.data, &ids, true, |_| c.check())?;
        ensure!(plan["invalid"] == 0, "Resolve invalid filenames");
        run(&tx, &root, &dir, &request, &c, |n| {
            let _ = progress.send(n);
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::{self, Sources};
    #[test]
    fn export_integrity_collisions_cancellation_and_failure() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let lib = library::create(dir.path(), "Studio")?;
        let photo = include_bytes!("../../../tests/fixtures/1.jpg");
        let source = dir.path().join("one.jpg");
        fs::write(&source, photo)?;
        let c = Control::default();
        import::run(
            &lib.root,
            Sources::Paths(vec![source.clone()]),
            1,
            &c,
            |_| {},
        )?;
        let out = dir.path().join("out");
        fs::create_dir(&out)?;
        let db = &lib.db;
        db.execute_batch("INSERT INTO folders(id,name) VALUES(1,'Work');UPDATE assets SET folder=1;INSERT INTO metadata VALUES(1,NULL,NULL,'GPS');")?;
        let mut r = Request {
            data: json!({"template":"{name}","manifest":"json","conflict":"number","folders":true}),
            ..Default::default()
        };
        let export = |r: &Request| -> Result<Value> {
            batch::plan(db, &r.data, &[1], true, |_| Ok(()))?;
            run(db, &lib.root, &out, r, &c, |_| {})
        };
        assert_eq!(export(&r)?["written"], 1);
        assert_eq!(fs::read(out.join("Work/one.jpg"))?, photo);
        let manifest = fs::read_to_string(out.join("manifest.json"))?;
        assert!(!manifest.contains("GPS"));
        assert_eq!(
            serde_json::from_str::<Value>(&manifest)?[0]["file"],
            "Work/one.jpg"
        );
        r.data["manifest"] = json!("csv");
        assert_eq!(export(&r)?["written"], 1);
        assert_eq!(fs::read(out.join("Work/one (2).jpg"))?, photo);
        assert_eq!(csv("=cmd"), "\"'=cmd\"");
        r.data["conflict"] = json!("skip");
        assert_eq!(export(&r)?["skipped"], 1);
        assert!(destination(&lib.root.join("originals"), &lib.root).is_err());
        assert!(room(12, 11).is_err());
        assert!(available(&out, "../other.jpg", true).is_err());
        assert!(copy(&source, &out.join("bad.jpg"), "bad", &c).is_err());
        assert!(!out.join("bad.jpg").exists());
        db.execute("UPDATE folders SET name='..'", [])?;
        assert_eq!(export(&r)?["failed"], json!([1]));
        let stopped = Control::default();
        stopped.set("cancel");
        assert!(copy(&source, &out.join("new.jpg"), "", &stopped).is_err());
        assert!(!out.join("new.jpg").exists());
        assert_eq!(fs::read(source)?, photo);
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            symlink(&lib.root, out.join("linked"))?;
            db.execute("UPDATE folders SET name='linked'", [])?;
            assert_eq!(export(&r)?["failed"], json!([1]));
            let locked = out.join("locked");
            fs::create_dir(&locked)?;
            fs::set_permissions(&locked, fs::Permissions::from_mode(0o500))?;
            if fs::File::create_new(locked.join("probe")).is_err() {
                assert!(NamedTempFile::new_in(&locked).is_err());
            }
            fs::set_permissions(locked, fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }
}

#[test]
#[ignore = "release verified export throughput"]
fn export_benchmark() -> Result<()> {
    use sha2::{Digest, Sha256};
    let dir = tempfile::tempdir()?;
    let src = dir.path().join("source");
    let c = Control::default();
    let bytes = (0..1048576)
        .map(|i| (i * 73 + i / 19) as u8)
        .collect::<Vec<_>>();
    fs::write(&src, &bytes)?;
    let key = storage::hex(Sha256::new().chain_update(bytes));
    let start = std::time::Instant::now();
    for i in 0..256 {
        copy(&src, &dir.path().join(format!("file{i}")), &key, &c)?;
    }
    println!(
        "256 MiB verified export copy, fsync and digest {:.1} MiB/s",
        256. / start.elapsed().as_secs_f64()
    );
    Ok(())
}
