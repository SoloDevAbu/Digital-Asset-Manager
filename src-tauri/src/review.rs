//! A review is a session-scoped snapshot. File checks never authorize source deletion.
use crate::{
    import::Control,
    job, library, manage, operations,
    similar::{self, Pair},
    storage, Reply, Shared,
};
use anyhow::{ensure, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::ipc::Channel;

#[derive(Default)]
pub struct Results {
    revision: i64,
    pairs: Vec<Pair>,
    indexed: usize,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Review {
    action: String,
    start: usize,
    limit: u32,
    anchor: i64,
    member: i64,
    keep: i64,
    first: String,
    second: String,
    merge: bool,
}
fn revision(db: &Connection) -> Result<i64> {
    Ok(db.query_row("SELECT revision FROM sequence", [], |r| r.get(0))?)
}
fn asset(db: &Connection, id: i64) -> Result<Value> {
    Ok(db.prepare_cached("SELECT a.name,a.format,a.width,a.height,a.bytes,a.added,a.modified,a.preview,a.trashed,a.path,m.digest,coalesce(o.filename,a.name),coalesce(r.stars,0),EXISTS(SELECT 1 FROM favorites WHERE asset=a.id) FROM assets a JOIN managed m ON m.asset=a.id LEFT JOIN original_names o ON o.asset=a.id LEFT JOIN ratings r ON r.asset=a.id WHERE a.id=?")?.query_row([id],|r|Ok(json!({
        "id":id,"name":r.get::<_,String>(0)?,"format":r.get::<_,String>(1)?,"width":r.get::<_,i64>(2)?,"height":r.get::<_,i64>(3)?,"bytes":r.get::<_,i64>(4)?,"added":r.get::<_,i64>(5)?,"modified":r.get::<_,i64>(6)?,"preview":r.get::<_,Option<i64>>(7)?,"trashed":r.get::<_,bool>(8)?,"path":r.get::<_,String>(9)?,"digest":r.get::<_,String>(10)?,"original":r.get::<_,String>(11)?,"stars":r.get::<_,i64>(12)?,"favorite":r.get::<_,bool>(13)?
    })))?)
}
impl Results {
    fn page(&self, db: &Connection, start: usize) -> Result<Value> {
        ensure!(
            self.revision == revision(db)?,
            "Library changed. Run the comparison again."
        );
        let rows=self.pairs.iter().skip(start).take(40).map(|p|->Result<_>{
            let a=self.pairs.partition_point(|x|x.anchor<p.anchor);
            let b=self.pairs.partition_point(|x|x.anchor<=p.anchor);
            Ok(json!({"left":asset(db,p.anchor)?,"right":asset(db,p.member)?,"distance":p.distance,"group":b-a+1}))
        }).collect::<Result<Vec<_>>>()?;
        Ok(json!({"total":self.pairs.len(),"indexed":self.indexed,"rows":rows,"start":start}))
    }
}
pub fn digest(path: &Path, c: &Control) -> Result<String> {
    let mut file = fs::File::open(path)?;
    let before = file.metadata()?;
    ensure!(before.is_file(), "Expected a file");
    let mut buf = [0u8; 65536];
    let mut hash = Sha256::new();
    loop {
        c.check()?;
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    let after = path.metadata()?;
    ensure!(
        before.len() == after.len() && before.modified()? == after.modified()?,
        "File changed during verification"
    );
    Ok(storage::hex(hash))
}
fn verify(root: &Path, db: &Connection, id: i64, c: &Control, force: bool) -> Result<i64> {
    let path = storage::managed(root, db, id)?;
    let meta = path.metadata()?;
    let stamp = format!(
        "{}-{}",
        meta.modified()?
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos(),
        meta.len()
    );
    let (expected,cached,bytes):(String,Option<String>,i64)=db.prepare_cached("SELECT m.digest,v.stamp,a.bytes FROM managed m JOIN assets a ON a.id=m.asset LEFT JOIN verified v ON v.asset=m.asset WHERE m.asset=?")?.query_row([id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    ensure!(bytes == meta.len() as i64, "Stored size differs");
    if force || cached.as_ref() != Some(&stamp) {
        ensure!(
            digest(&path, c)? == expected,
            "Managed original has changed"
        );
        db.prepare_cached("INSERT OR REPLACE INTO verified VALUES(?,?)")?
            .execute(params![id, stamp])?;
    }
    Ok(bytes)
}
fn external(
    root: &Path,
    db: &Connection,
    paths: Vec<PathBuf>,
    c: &Control,
    progress: impl Fn(usize),
) -> Result<Value> {
    let mut rows = vec![];
    let mut total = 0;
    let mut checked = 0;
    let mut errors = 0;
    for path in paths {
        for entry in walkdir::WalkDir::new(path)
            .follow_root_links(false)
            .max_open(8)
            .into_iter()
            .filter_entry(|e| {
                !storage::linked(e.path())
                    && (!e.file_type().is_dir() || !e.path().join("library.json").exists())
            })
        {
            c.check()?;
            let Ok(e) = entry else {
                errors += 1;
                continue;
            };
            if !e.file_type().is_file() {
                continue;
            }
            checked += 1;
            if checked % 32 == 0 {
                progress(checked)
            }
            let check = || -> Result<Option<i64>> {
                ensure!(
                    !e.path().canonicalize()?.starts_with(root.canonicalize()?),
                    "Skip managed library"
                );
                if !db
                    .prepare_cached(
                        "SELECT 1 FROM assets WHERE trashed IN (0,1) AND bytes=? LIMIT 1",
                    )?
                    .exists([e.metadata()?.len()])?
                {
                    return Ok(None);
                }
                let id: Option<i64> = db
                    .prepare_cached("SELECT asset FROM managed WHERE digest=?")?
                    .query_row([digest(e.path(), c)?], |r| r.get(0))
                    .optional()?;
                if let Some(id) = id {
                    verify(root, db, id, c, false)?;
                }
                Ok(id)
            };
            match check() {
                Ok(Some(id)) => {
                    total += 1;
                    if rows.len() < 1000 {
                        rows.push(json!({"left":asset(db,id)?,"source":e.path().to_string_lossy(),"status":"Verified match"}))
                    }
                }
                Ok(None) => {}
                Err(_) => errors += 1,
            }
        }
    }
    c.check()?;
    Ok(json!({"rows":rows,"total":total,"checked":checked,"errors":errors}))
}
fn exact(
    root: &Path,
    db: &Connection,
    c: &Control,
    force: bool,
    progress: impl Fn(usize),
) -> Result<Value> {
    let mut rows = vec![];
    let mut errors = 0;
    let mut checked = 0;
    let mut total = 0;
    let mut q = db.prepare("SELECT asset FROM managed ORDER BY asset")?;
    for id in q.query_map([], |r| r.get::<_, i64>(0))? {
        c.check()?;
        let id = id?;
        checked += 1;
        if checked % 32 == 0 {
            progress(checked)
        }
        if verify(root, db, id, c, force).is_err() {
            errors += 1;
            if rows.len() < 1000 {
                rows.push(json!({"left":asset(db,id)?,"status":"Missing, unreadable or changed"}))
            }
        }
    }
    // Legacy assets carry no authority to open arbitrary paths. Accept only a
    // validated content address under originals with a second stored extension.
    let mut q=db.prepare("SELECT a.path,a.name FROM assets a LEFT JOIN managed m ON m.asset=a.id WHERE m.asset IS NULL AND a.path GLOB 'originals/*' AND a.trashed=0")?;
    let mut data = q.query([])?;
    while let Some(r) = data.next()? {
        c.check()?;
        let path: String = r.get(0)?;
        let Some((key, ext)) = path.rsplit('/').next().unwrap().rsplit_once('.') else {
            continue;
        };
        if storage::relative(key, ext).ok().as_ref() != Some(&path) {
            continue;
        }
        let id: Option<i64> = db
            .query_row(
                "SELECT asset FROM managed WHERE digest=? AND lower(ext)!=lower(?)",
                params![key, ext],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = id {
            if storage::target(root, key, ext, false)
                .and_then(|p| digest(&p, c))
                .is_ok_and(|h| h == key)
                && verify(root, db, id, c, false).is_ok()
            {
                total += 1;
                if rows.len() < 1000 {
                    rows.push(json!({"left":asset(db,id)?,"source":format!("{} · {}",r.get::<_,String>(1)?,path),"status":"Verified legacy record · read only"}))
                }
            }
        }
    }
    c.check()?;
    Ok(json!({"checked":checked,"total":total,"errors":errors,"rows":rows}))
}
fn merge(db: &Connection, keep: i64, other: i64) -> Result<()> {
    for (table, col) in [
        ("asset_tags", "tag"),
        ("asset_collections", "collection"),
        ("ratings", "stars"),
    ] {
        db.execute(
            &format!("INSERT OR IGNORE INTO {table} SELECT ?,{col} FROM {table} WHERE asset=?"),
            [keep, other],
        )?;
    }
    db.execute("INSERT OR IGNORE INTO metadata(asset) VALUES(?)", [keep])?;
    db.execute("UPDATE metadata AS k SET description=coalesce(nullif(k.description,''),o.description),source=coalesce(nullif(k.source,''),o.source) FROM metadata AS o WHERE k.asset=? AND o.asset=?",[keep,other])?;
    db.execute("INSERT OR IGNORE INTO properties SELECT ?,key,field,value,searchable FROM properties WHERE asset=? AND key!='notes'",[keep,other])?;
    db.execute_batch("CREATE TEMP TABLE IF NOT EXISTS affected(id INTEGER PRIMARY KEY)")?;
    db.execute("INSERT OR IGNORE INTO affected VALUES(?)", [keep])?;
    library::sync_tags(db)
}
fn cleanup(
    db: &mut Connection,
    root: &Path,
    c: &Control,
    r: &Review,
    results: &Results,
) -> Result<Value> {
    ensure!(
        r.anchor != r.member && [r.anchor, r.member].contains(&r.keep),
        "Choose a keeper"
    );
    let other = if r.keep == r.anchor {
        r.member
    } else {
        r.anchor
    };
    ensure!(
        results
            .pairs
            .iter()
            .any(|p| p.anchor == r.anchor && p.member == r.member),
        "Review this pair again"
    );
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    ensure!(
        revision(&tx)? == results.revision,
        "Library changed. Compare again."
    );
    for (id, key) in [(r.anchor, &r.first), (r.member, &r.second)] {
        ensure!(tx.prepare("SELECT 1 FROM managed m JOIN assets a ON a.id=m.asset WHERE m.asset=? AND m.digest=? AND a.trashed=0")?.exists(params![id,key])?,"Review identity changed");
        verify(root, &tx, id, c, true)?;
    }
    let bytes: i64 = tx.query_row("SELECT bytes FROM assets WHERE id=?", [other], |r| r.get(0))?;
    if r.action == "trash" {
        if r.merge {
            merge(&tx, r.keep, other)?
        }
        manage::visibility(&tx, other, false)?;
        tx.execute_batch("DELETE FROM edits; INSERT OR IGNORE INTO preferences VALUES('dynamic','1'); UPDATE sequence SET revision=revision+1;")?;
        crate::discovery::flush(&tx)?;
    }
    c.check()?;
    tx.commit()?;
    Ok(json!({"bytes":bytes}))
}

#[tauri::command]
pub async fn review_assets(
    state: tauri::State<'_, Shared>,
    session: u64,
    request: Review,
    progress: Channel<usize>,
) -> Reply<Value> {
    job(&state,move |s|{
        let r=request;
        if matches!(r.action.as_str(),"page"|"close"|"recent"){
            return s.with(session,|lib|{
                let mut result=s.review.lock().unwrap();
                if r.action=="page"{return result.page(&lib.db,r.start)}
                *result=Results::default();
                if r.action=="close"{return Ok(Value::Null)}
                let mut rows=vec![];
                let mut q=lib.db.prepare("SELECT asset,filename,checked FROM prevented ORDER BY id DESC")?;
                let mut data=q.query([])?;
                while let Some(row)=data.next()?{
                    rows.push(json!({"left":asset(&lib.db,row.get(0)?)?,"source":row.get::<_,String>(1)?,"checked":row.get::<_,i64>(2)?,"status":"Prevented on import"}))
                }
                Ok(json!({"total":rows.len(),"rows":rows}))
            })
        }
        let c=Arc::new(Control::default());
        let (root,_lease)=operations::reserve(s,session,c.clone())?;
        let mut db=library::writer(&root)?;
        let send=|n|{let _=progress.send(n);};
        match r.action.as_str(){
            "files"|"folders"=>{
                let dialog=rfd::FileDialog::new().set_title("Check for existing copies");
                let paths=if r.action=="files"{dialog.pick_files()}else{dialog.pick_folders()};
                match paths{Some(paths)=>external(&root,&db,paths,&c,send),None=>Ok(Value::Null)}
            },
            "verify"|"deep"=>exact(&root,&db,&c,r.action=="deep",send),
            "compare"=>{
                let tx=db.transaction()?;
                let rev=revision(&tx)?;
                let (indexed,pairs)=similar::groups(&tx,r.limit,|n|{send(n);c.check()})?;
                let result=Results{revision:rev,pairs,indexed};
                let page=result.page(&tx,0)?;
                tx.commit()?;
                *s.review.lock().unwrap()=result;
                Ok(page)
            }
            "dismiss"|"ignore"|"reset"=>{
                let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if r.action=="reset"{tx.execute("DELETE FROM dismissed",[])?;}
                else{
                    let result=s.review.lock().unwrap();
                    ensure!(result.revision==revision(&tx)?,"Review changed");
                    for p in result.pairs.iter().filter(|p|p.anchor==r.anchor&&(r.action=="ignore"||p.member==r.member)){
                        c.check()?;
                        tx.prepare_cached("INSERT OR IGNORE INTO dismissed VALUES(min(?1,?2),max(?1,?2))")?.execute([p.anchor,p.member])?;
                    }
                }
                tx.commit()?;
                *s.review.lock().unwrap()=Results::default();
                Ok(Value::Null)
            }
            "confirm"|"trash"=>{
                let summary=cleanup(&mut db,&root,&c,&r,&s.review.lock().unwrap())?;
                if r.action=="confirm"{return Ok(summary)}
                s.with(session,|lib|{lib.view=None; Ok(json!(lib.info(session)?))})
            }
            _=>anyhow::bail!("Unknown review action")
        }
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::{self, Sources};
    #[test]
    fn verified_review_legacy_ignored_and_restore() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut lib = library::create(dir.path(), "Studio")?;
        let jpg = include_bytes!("../../tests/fixtures/2.jpg");
        let source = dir.path().join("photo.jpg");
        fs::write(&source, jpg)?;
        let copy = dir.path().join("other.jpg");
        let mut second = jpg.to_vec();
        second.extend_from_slice(b"trailer");
        fs::write(&copy, &second)?;
        let c = Control::default();
        let import = || {
            import::run(
                &lib.root,
                Sources::Paths(vec![source.clone(), copy.clone()]),
                1,
                &c,
                |_| {},
            )
        };
        assert_eq!(import()?.imported, 2);
        assert_eq!(import()?.duplicates, 2);
        let db = &mut lib.db;
        let matches = external(&lib.root, db, vec![source.clone()], &c, |_| {})?;
        assert_eq!(matches["total"], 1);
        let first = asset(db, 1)?["digest"].as_str().unwrap().to_owned();
        let other = asset(db, 2)?["digest"].as_str().unwrap().to_owned();
        let legacy = storage::target(&lib.root, &first, "jpeg", true)?;
        fs::copy(storage::managed(&lib.root, db, 1)?, &legacy)?;
        db.execute("INSERT INTO assets(id,name,path,format,width,height,bytes,added,created,modified) SELECT 3,'legacy',?,'JPG',width,height,bytes,added,created,modified FROM assets WHERE id=1",[storage::relative(&first,"jpeg")?])?;
        assert_eq!(exact(&lib.root, db, &c, false, |_| {})?["total"], 1);
        db.execute_batch(
            "INSERT INTO fingerprints SELECT asset,1,'stamp',zeroblob(16),0 FROM managed;
    INSERT INTO dismissed VALUES(1,2);",
        )?;
        assert!(similar::groups(db, 12, |_| Ok(()))?.1.is_empty());
        db.execute_batch("DELETE FROM dismissed;INSERT INTO metadata VALUES(1,'retain',null,null),(2,'conflict','https://example.test',null);
    INSERT INTO ratings VALUES(1,2),(2,5); INSERT INTO tags(name,normalized) VALUES('Work','work'); INSERT INTO asset_tags VALUES(2,1);
    INSERT INTO properties VALUES(2,'author',null,'Writer','Writer');")?;
        let (indexed, pairs) = similar::groups(db, 12, |_| Ok(()))?;
        assert_eq!(pairs.len(), 1);
        let p = pairs[0];
        let results = Results {
            revision: revision(db)?,
            pairs,
            indexed,
        };
        let mut r = Review {
            action: "trash".into(),
            anchor: p.anchor,
            member: p.member,
            first,
            second: other,
            merge: true,
            ..Default::default()
        };
        if p.anchor == 2 {
            std::mem::swap(&mut r.first, &mut r.second)
        }
        assert!(cleanup(db, &lib.root, &c, &r, &results).is_err());
        r.keep = 1;
        let original = storage::managed(&lib.root, db, 2)?;
        let saved = fs::read(&original)?;
        fs::write(&original, b"broken")?;
        assert_eq!(exact(&lib.root, db, &c, true, |_| {})?["errors"], 1);
        assert!(cleanup(db, &lib.root, &c, &r, &results).is_err());
        assert_eq!(asset(db, 2)?["trashed"], false);
        fs::write(&original, saved)?;
        cleanup(db, &lib.root, &c, &r, &results)?;
        assert_eq!(asset(db, 2)?["trashed"], true);
        assert_eq!(asset(db, 1)?["stars"], 2);
        assert!(cleanup(db, &lib.root, &c, &r, &results).is_err());
        manage::change(db, &[2], "restore")?;
        assert_eq!(lib.detail(1)?.description, "retain");
        assert_eq!(lib.detail(1)?.source, "https://example.test");
        assert_eq!(lib.detail(1)?.tags, ["Work"]);
        assert_eq!(lib.detail(2)?.description, "conflict");
        assert_eq!(fs::read(source)?, jpg);
        assert_eq!(fs::read(copy)?, second);
        assert!(!lib.db.prepare("PRAGMA foreign_key_check")?.exists([])?);
        Ok(())
    }
    #[test]
    fn recover_v7() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let lib = library::create(dir.path(), "Existing")?;
        let root = lib.root.clone();
        lib.db.execute_batch("DROP TABLE board_items; DROP TABLE boards; DROP TABLE image_recipes; DROP TABLE image_lineage; DROP TRIGGER font_identity; DROP TABLE font_scripts; DROP TABLE font_faces; DROP TRIGGER reset_identity; DROP TABLE fingerprints;DROP TABLE dismissed;DROP TABLE verified;DROP TABLE prevented;PRAGMA user_version=7; CREATE TABLE dismissed(conflict)")?;
        drop(lib);
        assert!(library::open(&root).is_err());
        let db = library::writer(&root)?;
        assert_eq!(
            db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
            7
        );
        assert!(db.prepare("SELECT * FROM fingerprints").is_err());
        db.execute_batch("DROP TABLE dismissed")?;
        drop(db);
        let lib = library::open(&root)?;
        assert_eq!(
            lib.db
                .query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
            12
        );
        Ok(())
    }
}
