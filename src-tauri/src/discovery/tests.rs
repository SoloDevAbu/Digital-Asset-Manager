use super::*;
use crate::library::{create, Library};
fn fixture() -> Result<(tempfile::TempDir, Library)> {
    let dir = tempfile::tempdir()?;
    let lib = create(dir.path(), "Local")?;
    lib.db.execute_batch("BEGIN;
    INSERT INTO folders(id,name,parent) VALUES(1,'Root',NULL),(2,'UI Design',1);
    INSERT INTO collections(id,name) VALUES(1,'Inspiration');
    INSERT INTO assets(id,name,path,format,width,height,bytes,added,created,modified,folder) VALUES
      (1,'Dashboard','a','PNG',3840,2160,6280100,unixepoch(),unixepoch('2025-03-09','utc'),10,2),
      (2,'Dashboard review.JPG','b','JPG',0,0,40,unixepoch()-86400,0,0,NULL),
      (3,'Foto de Álvaro + 東京_100%.png','c','PNG',200,300,8,unixepoch()-20000000,unixepoch('2025-03-10','utc'),0,NULL),
      (4,'Mockup','d','PDF',0,0,5,1234,0,0,NULL);
    INSERT INTO positions SELECT 'added',4-id,id FROM assets;
    INSERT INTO positions SELECT 'untagged',4-id,id FROM assets WHERE id IN (2,4);
    INSERT INTO ratings VALUES(1,5);
    INSERT INTO favorites VALUES(1);
    INSERT INTO tags(id,name,normalized,category) VALUES(1,'Design','design','Work'),(2,'Dashboard','dashboard','Work');
    INSERT INTO asset_tags VALUES(1,1),(3,2);
    INSERT INTO asset_labels VALUES(1,1);
    INSERT INTO asset_collections VALUES(1,1);
    INSERT INTO metadata VALUES(4,'dashboard website','https://studio.invalid/alpha','uniqueExpression');
    UPDATE counts SET total=4 WHERE scope='all';
    COMMIT;")?;
    index::rebuild(&lib.db)?;
    Ok((dir, lib))
}
fn q(text: &str) -> Query {
    Query {
        scope: "all".into(),
        order: "added".into(),
        relevance: true,
        text: text.into(),
        ..Default::default()
    }
}
fn ids(lib: &mut Library, text: &str) -> Result<Vec<i64>> {
    Ok(lib
        .page(q(text), 0, 80)?
        .items
        .iter()
        .map(|a| a.id)
        .collect())
}
#[test]
fn relevance_unicode_phrases_and_places() -> Result<()> {
    let (_dir, mut lib) = fixture()?;
    assert_eq!(ids(&mut lib, "dashboard")?, [1, 2, 3, 4]);
    for term in [
        "ALVARO",
        "東京",
        "*varo*",
        "\"Foto de Álvaro\"",
        "name:\"FOTO DE ÁLVARO + 東京_100%.png\"",
    ] {
        assert_eq!(ids(&mut lib, term)?, [3], "{term}")
    }
    for term in [
        "insp",
        "ui",
        "ui insp",
        "folder:\"UI Design\"",
        "nested:Root",
        "collection:Inspiration",
        "group:work tag:design",
    ] {
        assert_eq!(ids(&mut lib, term)?, [1], "{term}")
    }
    for term in [
        "studio",
        "alpha",
        "uniqueExpression",
        "\"dashboard website\"",
    ] {
        assert_eq!(ids(&mut lib, term)?, [4])
    }
    assert_eq!(ids(&mut lib, "dashboard review")?, [2]);
    assert_eq!(
        lib.page(
            Query {
                fuzzy: true,
                ..q("reviev")
            },
            0,
            80
        )?
        .total,
        1
    );
    assert_eq!(
        lib.page(
            Query {
                scope: "folder:2".into(),
                ..q("dashboard")
            },
            0,
            80
        )?
        .total,
        1
    );
    Ok(())
}
#[test]
fn filters_dates_and_missing_values() -> Result<()> {
    let (_dir, mut lib) = fixture()?;
    for term in [
        "dashboard tag:design ext:png rating:>=4",
        "type:image width:>=1920 height:>=1080 size:>5MB -tag:archived",
        "favorite:true added:30d label:red",
        "rating:5 orientation:landscape ratio:16:9 resolution:>8MP",
        "created:2025-03-09",
        "added:today",
        "width:>=1 -tag:dashboard",
    ] {
        assert_eq!(ids(&mut lib, term)?, [1], "{term}")
    }
    assert_eq!(ids(&mut lib, "width:<500")?, [3]);
    assert!(ids(&mut lib, "created:<2025-03-09")?.is_empty());
    assert_eq!(ids(&mut lib, "created:>2025-03-09")?, [3]);
    assert_eq!(
        ids(&mut lib, "untagged:true unorganized:true rating:0")?,
        [2, 4]
    );
    let rule = json!({"field":"all","children":[{"field":"any","children":[{"field":"ext","value":"pdf"},{"field":"width","op":"between","value":"100","end":"300"}]},{"field":"created","op":"empty","exclude":true}]});
    let preview = dispatch(&lib.db, json!({"action":"preview","rule":rule}))?;
    assert_eq!(preview["count"], 1);
    assert_eq!(preview["names"][0], "Foto de Álvaro + 東京_100%.png");
    Ok(())
}
#[test]
fn reject_invalid_input_and_escape_literals() -> Result<()> {
    let (_dir, mut lib) = fixture()?;
    assert_eq!(ids(&mut lib, "")?.len(), 4);
    for bad in [
        "-",
        "\"",
        "\"\"",
        "name:",
        "rating:>7",
        "size:>5PB",
        "folder:\"unclosed",
        "added:2024-02-31",
        "added:0d",
        "nope:x",
        "height:NaN",
        "favorite:1=1",
        "all:x",
        "tag:>bad",
    ] {
        assert!(ids(&mut lib, bad).is_err(), "{bad}");
    }
    for term in [
        "\"OR NOT *\"",
        "name:\"' OR 1=1 --\"",
        "\"hello\"\" OR (abc)\"",
        "name:\"%\"",
    ] {
        assert!(ids(&mut lib, term)?.is_empty())
    }
    for op in ["like", "drop", "prefix"] {
        assert!(dispatch(
            &lib.db,
            json!({"action":"preview","rule":{"field":"rating","op":op,"value":"3"}})
        )
        .is_err())
    }
    assert!(ids(&mut lib, &"x ".repeat(33)).is_err());
    assert_eq!(ids(&mut lib, "")?.len(), 4);
    Ok(())
}
#[test]
fn saved_rules_history_and_repair() -> Result<()> {
    let (_dir, lib) = fixture()?;
    let db = &lib.db;
    let rule = dispatch(
        db,
        json!({"action":"parse","query":{"scope":"folder:2","text":"tag:design","format":"PNG","order":"added"}}),
    )?;
    assert_eq!(rule["children"][0]["id"], 1);
    let mut r = json!({"action":"save","name":"Design","color":"#7788ee","icon":"spark","kind":"smart","rule":rule});
    let id = dispatch(db, r.clone())?;
    let second = dispatch(db, r.clone())?;
    dispatch(db, json!({"action":"move","id":second,"direction":-1}))?;
    assert_eq!(
        dispatch(db, json!({"action":"list","kind":"smart"}))?["items"][0]["id"],
        second
    );
    r["id"] = id.clone();
    r["name"] = json!("Studio");
    dispatch(db, r)?;
    assert_eq!(
        dispatch(db, json!({"action":"counts","ids":[id,second]}))?,
        json!([[1, 1], [2, 1]])
    );
    db.execute(
        "UPDATE tags SET name='Designers',normalized='designers' WHERE id=1",
        [],
    )?;
    assert_eq!(
        dispatch(db, json!({"action":"get","id":id}))?["rule"]["children"][0]["value"],
        "Designers"
    );
    db.execute("DELETE FROM tags WHERE id=1", [])?;
    repair_links(db, "tag", 0)?;
    db.execute(
        "INSERT INTO tags(id,name,normalized) VALUES(1,'Other','other')",
        [],
    )?;
    assert_eq!(
        dispatch(db, json!({"action":"get","id":id}))?["rule"]["children"][0]["id"],
        0
    );
    dispatch(db, json!({"action":"remove","id":id}))?;
    assert!(dispatch(db, json!({"action":"get","id":id})).is_err());
    for text in ["first", "tag:design", "second", "tag:design"] {
        dispatch(db, json!({"action":"remember","text":text,"limit":2}))?;
    }
    let suggest = json!({"action":"suggest","limit":2});
    let result = dispatch(db, suggest.clone())?;
    assert_eq!(result["history"], json!([["tag:design", 2], ["second", 1]]));
    assert_eq!(result["frequent"][0][1], 2);
    dispatch(db, json!({"action":"forget","text":"tag:design"}))?;
    dispatch(db, json!({"action":"trim","limit":0}))?;
    assert_eq!(dispatch(db, suggest)?["history"], json!([]));
    Ok(())
}
#[test]
fn transactional_updates_and_recovery() -> Result<()> {
    let (_dir, mut lib) = fixture()?;
    let tx = lib.db.transaction()?;
    tx.execute("UPDATE metadata SET source='revised' WHERE asset=4", [])?;
    tx.execute("UPDATE folders SET name='Library' WHERE id=2", [])?;
    flush(&tx)?;
    tx.commit()?;
    assert_eq!(ids(&mut lib, "revised")?, [4]);
    assert_eq!(ids(&mut lib, "library")?, [1]);
    assert!(ids(&mut lib, "alpha")?.is_empty());
    lib.db.execute("DELETE FROM search WHERE asset=1", [])?;
    assert!(index::verify(&lib.db).is_err());
    let tx = lib.db.transaction()?;
    index::rebuild(&tx)?;
    tx.rollback()?;
    assert!(index::verify(&lib.db).is_err());
    index::rebuild(&lib.db)?;
    assert_eq!(ids(&mut lib, "Dashboard")?.len(), 4);
    Ok(())
}

#[test]
fn upgrade_v4_indexes_metadata_and_names_once() -> Result<()> {
    let dir = tempfile::tempdir()?;
    for folder in crate::library::DIRS {
        std::fs::create_dir(dir.path().join(folder))?;
    }
    std::fs::write(
        dir.path().join("library.json"),
        r#"{"format":"digital-asset-manager","version":1}"#,
    )?;
    let db = Connection::open(dir.path().join("database/catalog.sqlite"))?;
    for migration in [
        include_str!("../../migrations/001.sql"),
        include_str!("../../migrations/002.sql"),
        include_str!("../../migrations/003.sql"),
        include_str!("../../migrations/004.sql"),
    ] {
        db.execute_batch(migration)?;
    }
    db.execute_batch(
        "INSERT INTO libraries VALUES(1,'Original',0);
 INSERT INTO folders(id,name) VALUES(1,'Archive');
 INSERT INTO assets VALUES(1,1,'Evening.jpg','originals/Evening.jpg','JPG',1,1,1,5,1,1,0,NULL);
 INSERT INTO metadata VALUES(1,'Sunset','gallery','');
 INSERT INTO positions VALUES('added',-2,1);
 INSERT INTO search(rowid,name,description,asset) VALUES(-1,'Evening.jpg','Sunset',1);
 UPDATE counts SET total=1 WHERE scope='all';",
    )?;
    drop(db);
    for _ in 0..2 {
        let mut lib = crate::library::open(dir.path())?;
        index::verify(&lib.db)?;
        for term in ["archive", "gallery", "*veni*"] {
            assert_eq!(ids(&mut lib, term)?, [1])
        }
    }
    Ok(())
}

#[test]
fn metadata_migration_rolls_back_ddl_and_version() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    for sql in [
        include_str!("../../migrations/001.sql"),
        include_str!("../../migrations/002.sql"),
        include_str!("../../migrations/003.sql"),
        include_str!("../../migrations/004.sql"),
        include_str!("../../migrations/005.sql"),
    ] {
        db.execute_batch(sql)?
    }
    db.execute_batch("CREATE TABLE properties(bad TEXT)")?;
    {
        let tx = db.transaction()?;
        assert!(tx
            .execute_batch(include_str!("../../migrations/006.sql"))
            .is_err());
    }
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
        5
    );
    assert!(!db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='fields'")?
        .exists([])?);
    db.execute_batch("DROP TABLE properties")?;
    let tx = db.transaction()?;
    tx.execute_batch(include_str!("../../migrations/006.sql"))?;
    tx.commit()?;
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
        6
    );
    Ok(())
}
#[test]
fn color_index_and_smart_rules() -> Result<()> {
    use crate::color::*;
    let (_dir, mut lib) = fixture()?;
    let fill = |id, rgb| {
        store(
            &lib.db,
            id,
            "fixture",
            Some(&Analysis {
                colors: vec![(rgb, 8000), (0xffffff, 2000)],
                brightness: 90,
                saturation: 80,
                gray: false,
                warmth: 1,
            }),
        )
    };
    fill(1, 0xff5733)?;
    fill(2, 0xfa5533)?;
    assert_eq!(ids(&mut lib, "color:#ff5733")?, [1, 2]);
    assert!(ids(&mut lib, "dominant:#FFFFFF")?.is_empty());
    assert_eq!(
        ids(&mut lib, "color:#FFFFFF tag:Design rating:>=4 type:image")?,
        [1]
    );
    assert_eq!(
        ids(
            &mut lib,
            "brightness:>70 saturation:>=80 grayscale:false temperature:warm"
        )?,
        [1, 2]
    );
    assert_eq!(ids(&mut lib, "indexed:false")?, [3, 4]);
    assert!(ids(&mut lib, "color:#xyz").is_err());
    assert_eq!(ids(&mut lib, "color:#ffffff color:#ff5733")?, [1, 2]);
    assert!(ids(&mut lib, "color:#00ff00 color:#ff5733")?.is_empty());
    assert_eq!(ids(&mut lib, "color:#ff5733 label:red")?, [1]);
    let mut any = q("");
    any.rules = Some(serde_json::from_value(json!({"field":"any","children":[
      {"field":"color","value":"#ff5733","end":"0,80"},
      {"field":"all","children":[{"field":"dominant","value":"#fa5533","end":"0,80"},{"field":"temperature","value":"warm"}]}
    ]}))?);
    assert_eq!(lib.page(any, 0, 80)?.total, 2);
    let mut exact = q("");
    exact.rules = Some(serde_json::from_value(
        json!({"field":"color","value":"#ffffff","end":"0,21"}),
    )?);
    assert_eq!(lib.page(exact, 0, 80)?.total, 0);
    let rev = lib.page(q("color:#ffffff"), 0, 80)?.revision;
    lib.db.execute(
        "UPDATE preferences SET value=value+1 WHERE key='color_epoch'",
        [],
    )?;
    assert_ne!(rev, lib.page(q("color:#ffffff"), 0, 80)?.revision);
    lib.db
        .execute("UPDATE assets SET trashed=1 WHERE id=1", [])?;
    let mut trash = q("color:#ffffff");
    trash.scope = "trash".into();
    assert_eq!(lib.page(trash, 0, 80)?.total, 1);
    lib.db
        .execute("UPDATE assets SET trashed=0 WHERE id=1", [])?;

    let mut query = q("");
    query.rules = Some(serde_json::from_value(
        json!({"field":"palette","value":"#ff5733@8000,#FFFFFF@2000","end":"0,20"}),
    )?);
    assert_eq!(lib.page(query.clone(), 0, 80)?.total, 1);
    let smart = dispatch(
        &lib.db,
        json!({"action":"save","name":"Coral","kind":"smart","icon":"spark","color":"#ff5733","rule":query.rules}),
    )?;
    assert_eq!(
        dispatch(&lib.db, json!({"action":"counts","ids":[smart]}))?[0][1],
        1
    );
    lib.db.execute("UPDATE color_analysis SET version=0", [])?;
    lib.view = None;
    assert!(ids(&mut lib, "color:#ff5733")?.is_empty());
    lib.db.execute("DELETE FROM assets WHERE id=1", [])?;
    assert!(!lib
        .db
        .prepare("SELECT 1 FROM swatches WHERE asset=1")?
        .exists([])?);
    Ok(())
}
#[test]
fn color_migration_rolls_back() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    db.execute_batch("PRAGMA user_version=6;CREATE TABLE swatches(x)")?;
    {
        let tx = db.transaction()?;
        assert!(tx
            .execute_batch(include_str!("../../migrations/007.sql"))
            .is_err());
    }
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))?,
        6
    );
    assert!(db.prepare("SELECT * FROM color_analysis").is_err());
    Ok(())
}

#[test]
fn revisiting_queries_keeps_order_and_rejects_old_snapshots() -> Result<()> {
    let (_dir, mut lib) = fixture()?;
    assert_eq!(ids(&mut lib, "dashboard rating:>=4")?, [1]);
    assert_eq!(ids(&mut lib, "dashboard")?, [1, 2, 3, 4]);
    assert_eq!(ids(&mut lib, "dashboard rating:>=4")?, [1]);
    assert_eq!(ids(&mut lib, "dashboard")?, [1, 2, 3, 4]);
    lib.db
        .execute_batch("DELETE FROM ratings;UPDATE sequence SET revision=revision+1;")?;
    assert!(ids(&mut lib, "dashboard rating:>=4")?.is_empty());
    assert!(!reusable_text("ADDED:7d"));
    assert!(!reusable_text("\"modified\":today"));
    assert!(reusable_text("ext:jpg rating:>=4"));
    assert_eq!(ids(&mut lib, "dashboard rating:<=1")?, [1, 2, 3, 4]);
    Ok(())
}

#[test]
fn common_prefix_keeps_date_order_and_exact_matches_still_win() -> Result<()> {
    let (_dir, mut lib) = fixture()?;
    // No matching place, tag or description. Both names start with the prefix.
    lib.db
        .execute_batch("UPDATE assets SET name='Layout ' || id WHERE id IN (1,2)")?;
    index::rebuild(&lib.db)?;
    assert_eq!(ids(&mut lib, "lay")?, [2, 1]);
    lib.db
        .execute_batch("UPDATE assets SET name='Layout' WHERE id=1")?;
    index::rebuild(&lib.db)?;
    assert_eq!(ids(&mut lib, "layout")?, [1, 2]);
    Ok(())
}
