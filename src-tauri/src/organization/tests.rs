use super::*;
use crate::{
    catalog::Query,
    import::{self, Control, Sources},
    manage,
};
use std::{fs, time::Instant};

fn req(v: Value) -> Request {
    serde_json::from_value(v).unwrap()
}
fn apply(lib: &mut library::Library, v: Value, ids: &[i64]) -> Result<()> {
    write(&mut lib.db, &req(v), ids, None, |_| Ok(()))
}
fn ids(lib: &mut library::Library, scope: &str) -> Result<Vec<i64>> {
    Ok(lib
        .page(
            Query {
                scope: scope.into(),
                order: "added".into(),
                ..Default::default()
            },
            0,
            80,
        )?
        .items
        .iter()
        .map(|x| x.id)
        .collect())
}
fn fixture(n: usize) -> Result<(tempfile::TempDir, library::Library)> {
    let dir = tempfile::tempdir()?;
    let lib = library::create(dir.path(), "Studio")?;
    lib.db.execute_batch(&format!("BEGIN; WITH RECURSIVE numbers(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM numbers WHERE x<{n})
 INSERT INTO assets(id,name,path,format,width,height,bytes,added,created,modified) SELECT x,'Clip '||x,'originals/'||x,'JPG',200,300,256,1000001-x,123,123 FROM numbers;
 INSERT INTO positions SELECT 'added',id-1,id FROM assets;
 INSERT INTO positions SELECT 'untagged',id-1,id FROM assets;
 INSERT INTO search(rowid,name,asset) SELECT id,name,id FROM assets;
 UPDATE counts SET total={n} WHERE scope IN ('untagged','all'); COMMIT;"))?;
    Ok((dir, lib))
}

#[test]
fn hierarchy_history_and_safe_deletion() -> Result<()> {
    let (_dir, mut lib) = fixture(3)?;
    for k in ["folder", "collection"] {
        apply(
            &mut lib,
            json!({"action":"create","kind":k,"name":"Work"}),
            &[],
        )?;
        apply(
            &mut lib,
            json!({"action":"create","kind":k,"parent":1,"name":"Images"}),
            &[],
        )?;
        assert!(apply(
            &mut lib,
            json!({"action":"move","kind":k,"id":1,"parent":2}),
            &[]
        )
        .is_err());
        assert_eq!(read::browse(&lib.db, &req(json!({"kind":k})))?["total"], 2);
        assert_eq!(
            read::trail(&lib.db, &req(json!({"kind":k,"id":2})))?[0]["name"],
            "Work"
        );
        apply(
            &mut lib,
            json!({"action":"move","kind":k,"id":2,"before":1}),
            &[],
        )?;
        apply(
            &mut lib,
            json!({"action":"rename","kind":k,"id":2,"name":"Moved"}),
            &[],
        )?;
        apply(&mut lib, json!({"action":"undo"}), &[])?;
        assert_eq!(
            read::browse(&lib.db, &req(json!({"kind":k})))?["items"][0]["name"],
            "Images"
        );
        apply(&mut lib, json!({"action":"undo"}), &[])?;
        apply(
            &mut lib,
            json!({"action":"assign","kind":k,"id":2,"value":2}),
            &[1, 2],
        )?;
    }
    assert_eq!(ids(&mut lib, "nested:1")?, [1, 2]);
    assert_eq!(lib.info(1)?.counts["unorganized"], 1);
    apply(
        &mut lib,
        json!({"action":"assign","kind":"collection","id":1}),
        &[1],
    )?;
    apply(
        &mut lib,
        json!({"action":"delete","kind":"folder","id":1,"remove":true}),
        &[],
    )?;
    assert_eq!(lib.info(1)?.counts["unorganized"], 1);
    apply(
        &mut lib,
        json!({"action":"delete","kind":"collection","id":1}),
        &[],
    )?;
    assert_eq!(ids(&mut lib, "collection:2")?, [1, 2]);
    apply(
        &mut lib,
        json!({"action":"delete","kind":"collection","id":2}),
        &[],
    )?;
    assert_eq!(lib.info(1)?.counts["unorganized"], 3);
    assert_eq!(ids(&mut lib, "all")?.len(), 3);
    Ok(())
}

#[test]
fn tags_merge_search_rating_and_trash() -> Result<()> {
    let (_dir, mut lib) = fixture(4)?;
    apply(
        &mut lib,
        json!({"action":"assign","kind":"tag","name":" Sky  Blue, sky blue, Ocean"}),
        &[1, 3],
    )?;
    assert_eq!(lib.detail(1)?.tags, ["Ocean", "Sky Blue"]);
    assert_eq!(
        read::browse(&lib.db, &req(json!({"kind":"tag","search":"SKY"})))?["items"][0]["uses"],
        2
    );
    assert_eq!(ids(&mut lib, "untagged")?, [2, 4]);
    apply(&mut lib, json!({"action":"undo"}), &[])?;
    assert_eq!(ids(&mut lib, "untagged")?, [1, 2, 3, 4]);
    apply(&mut lib, json!({"action":"redo"}), &[])?;
    for (k, v) in [("label", 3), ("rating", 4), ("favorite", 1)] {
        apply(
            &mut lib,
            json!({"action":"assign","kind":k,"value":v}),
            &[1, 3],
        )?;
        apply(&mut lib, json!({"action":"undo"}), &[])?;
        apply(&mut lib, json!({"action":"redo"}), &[])?;
    }
    let summary = read::summary(&lib.db, &[1, 3])?;
    assert_eq!(summary["stars"], 4);
    assert_eq!(summary["tag"][0]["n"], 2);
    assert_eq!(read::summary(&lib.db, &[1, 2])?["stars"], -1);
    manage::change(&mut lib.db, &[3], "trash")?;
    apply(
        &mut lib,
        json!({"action":"merge","kind":"tag","id":1,"value":2}),
        &[],
    )?;
    assert_eq!(lib.info(1)?.labels[2].3, 1);
    assert_eq!(lib.info(1)?.counts["unrated"], 2);
    assert_eq!(lib.info(1)?.counts["favorites"], 1);
    manage::change(&mut lib.db, &[3], "restore")?;
    assert_eq!(ids(&mut lib, "rating:4")?, [1, 3]);
    assert_eq!(ids(&mut lib, "label:3")?, [1, 3]);
    assert_eq!(lib.detail(3)?.tags, ["Ocean"]);
    for (word, n) in [("Sky", 0), ("ocean", 2)] {
        assert_eq!(
            lib.page(
                Query {
                    scope: "all".into(),
                    text: word.into(),
                    order: "added".into(),
                    ..Default::default()
                },
                0,
                80
            )?
            .total,
            n
        );
    }
    apply(
        &mut lib,
        json!({"action":"delete","kind":"tag","id":2}),
        &[],
    )?;
    assert_eq!(ids(&mut lib, "untagged")?, [1, 2, 3, 4]);
    Ok(())
}

#[test]
fn import_to_destinations_preserves_originals_across_reopen() -> Result<()> {
    let (d, mut lib) = fixture(1)?;
    for (k, i) in [("folder", 1), ("collection", 2)] {
        apply(
            &mut lib,
            json!({"action":"create","kind":k,"name":"Travel"}),
            &[],
        )?;
        let file = d.path().join(format!("{i}.jpg"));
        let mut bytes = include_bytes!("../../../tests/fixtures/0.jpg").to_vec();
        bytes.push(i);
        fs::write(&file, &bytes)?;
        let run = import::run(
            &lib.root,
            Sources::Paths(vec![file.clone()]),
            1,
            &Control::with_destination(Some((k.into(), 1))),
            |_| {},
        )?;
        assert_eq!(run.imported, 1);
        let id = ids(&mut lib, &format!("{k}:1"))?[0];
        let path = lib.root.join(lib.detail(id)?.path);
        let old_hash = lib.detail(id)?.digest;
        apply(
            &mut lib,
            json!({"action":"property","name":"name","description":"Catalog only"}),
            &[id],
        )?;
        apply(
            &mut lib,
            json!({"action":"property","name":"copyright","description":"Studio"}),
            &[id],
        )?;
        assert_eq!(old_hash, lib.detail(id)?.digest);
        assert_eq!(path, lib.root.join(lib.detail(id)?.path));
        apply(
            &mut lib,
            json!({"action":"assign","kind":"tag","name":"Trips"}),
            &[id],
        )?;
        apply(&mut lib, json!({"action":"delete","kind":k,"id":1}), &[])?;
        assert_eq!(fs::read(file)?, bytes);
        assert_eq!(fs::read(path)?, bytes);
    }
    let path = lib.root.clone();
    drop(lib);
    let mut lib = library::open(&path)?;
    assert_eq!(ids(&mut lib, "tag:1")?.len(), 2);
    assert_eq!(lib.info(1)?.counts["unorganized"], 3);
    Ok(())
}
#[test]
fn cancel_or_stale_bulk_write_changes_nothing() -> Result<()> {
    let (_d, mut lib) = fixture(10000)?;
    let ids = (1..=10000).collect::<Vec<_>>();
    let tag = req(json!({"action":"assign","kind":"tag","name":"Landscape"}));
    assert!(write(&mut lib.db, &tag, &ids, Some(0), |pct| {
        ensure!(pct < 55, "Cancelled");
        Ok(())
    })
    .is_err());
    assert_eq!(lib.info(1)?.counts["untagged"], 10000);
    assert!(write(&mut lib.db, &tag, &ids, Some(1), |_| Ok(())).is_err());
    write(&mut lib.db, &tag, &ids, Some(0), |_| Ok(()))?;
    assert_eq!(lib.info(1)?.counts["untagged"], 0);
    apply(&mut lib, json!({"action":"undo"}), &[])?;
    assert_eq!(lib.info(1)?.counts["untagged"], 10000);
    Ok(())
}

#[test]
#[ignore = "release organization benchmark"]
fn organization_benchmark() -> Result<()> {
    for n in [100000, 500000] {
        let (_d, mut lib) = fixture(n)?;
        lib.db.execute_batch("BEGIN;
 INSERT INTO folders(id,name,parent,rank,expanded) SELECT id,'Group '||id,CASE WHEN id>100 THEN (id-1)/100 END,id,1 FROM assets WHERE id<=10000;
 INSERT INTO collections(id,name,parent,rank,expanded) SELECT id,name,parent,rank,expanded FROM folders;
 INSERT INTO tags(id,name,normalized) SELECT id,'Keyword '||id,'keyword '||id FROM assets WHERE id<=50000;
 INSERT INTO asset_tags SELECT id,(id+i*997)%50000+1 FROM assets CROSS JOIN (SELECT 1 AS i UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4);")?;
        // The fixture bypasses the normal organization writer. Finish the
        // 20,000 destination index updates here, before timing tag assignment.
        let index_start = Instant::now();
        crate::discovery::flush(&lib.db)?;
        lib.db.execute_batch("COMMIT;")?;
        println!(
            "Destination index for {n} assets {:?}",
            index_start.elapsed()
        );
        assert_eq!(
            lib.db
                .query_row("SELECT count(*) FROM places", [], |row| row
                    .get::<_, i64>(0))?,
            20_000
        );
        let mut elapsed;
        for kind in ["folder", "collection", "tag"] {
            let mut times = vec![];
            for i in 0..40 {
                let r = if kind == "tag" {
                    json!({"kind":kind,"search":format!("keyWORD {}",i),"filter":"suggest"})
                } else {
                    json!({"kind":kind,"start":i*230})
                };
                elapsed = Instant::now();
                let result = read::browse(&lib.db, &req(r))?;
                assert!(result["items"].as_array().unwrap().len() <= 96);
                times.push(elapsed.elapsed());
            }
            times.sort();
            println!("{n} {kind} page p95 {:?}", times[38]);
        }
        let all = (1..=100000).collect::<Vec<_>>();
        for (size, r) in [
            (
                10000,
                json!({"action":"assign","kind":"tag","name":"Spring"}),
            ),
            (
                100000,
                json!({"action":"assign","kind":"tag","name":"Summer"}),
            ),
            (
                100000,
                json!({"action":"assign","kind":"folder","value":500}),
            ),
            (0, json!({"action":"undo"})),
            (0, json!({"action":"redo"})),
        ] {
            elapsed = Instant::now();
            apply(&mut lib, r.clone(), &all[..size])?;
            println!("{n} {size} {r} {:?}", elapsed.elapsed());
        }
        elapsed = Instant::now();
        for i in 1..=100 {
            apply(
                &mut lib,
                json!({"action":"assign","kind":"collection","id":i}),
                &all[..20],
            )?;
            ids(&mut lib, &format!("folder:{i}"))?;
            ids(&mut lib, &format!("collection:{i}"))?;
        }
        println!("{n} 100 drops + 200 switches {:?}", elapsed.elapsed());
        for sql in ["SELECT id FROM tags WHERE normalized>='keyword 42' AND normalized<'keyword 43' ORDER BY normalized LIMIT 12","SELECT asset FROM asset_tags WHERE tag=77","SELECT asset FROM asset_collections WHERE collection=77","SELECT id FROM folders WHERE parent=9 ORDER BY rank"]{
     let plan:String=lib.db.query_row(&format!("EXPLAIN QUERY PLAN {sql}"),[],|r|r.get(3))?;
     println!("{plan}");assert!(plan.contains("SEARCH"));
 }
    }
    Ok(())
}

#[test]
fn upgrade_v3_preserves_memberships_and_normalizes_legacy_duplicates() -> Result<()> {
    let dir = tempfile::tempdir()?;
    for name in library::DIRS {
        fs::create_dir(dir.path().join(name))?;
    }
    fs::write(
        dir.path().join("library.json"),
        r#"{"format":"digital-asset-manager","version":1}"#,
    )?;
    let db = Connection::open(dir.path().join("database/catalog.sqlite"))?;
    db.execute_batch(include_str!("../../migrations/001.sql"))?;
    db.execute_batch("
      INSERT INTO libraries VALUES(1,'Previous',0);
      INSERT INTO folders VALUES(1,'Client',NULL);
      INSERT INTO collections VALUES(1,'Campaign',NULL);
      INSERT INTO assets VALUES(1,1,'Sky','originals/Sky','JPG',1,1,1,5,1,1,0,NULL),(2,NULL,'Bay','originals/Bay','JPG',1,1,1,4,1,1,1,NULL);
      INSERT INTO asset_collections VALUES(1,1);
      INSERT INTO tags VALUES(1,'Blue sky'),(2,' BLUE   SKY ');
      INSERT INTO asset_tags VALUES(1,1),(1,2),(2,2);
      INSERT INTO ratings VALUES(1,5);
      INSERT INTO positions VALUES('added',0,1),('name',0,1);
      INSERT INTO search(rowid,name,tags,asset) VALUES(1,'Sky','Blue sky BLUE SKY',1),(2,'Bay','BLUE SKY',2);
      UPDATE counts SET total=1 WHERE scope IN ('all','trash');")?;
    db.execute_batch(include_str!("../../migrations/002.sql"))?;
    db.execute_batch(include_str!("../../migrations/003.sql"))?;
    drop(db);
    let mut lib = library::open(dir.path())?;
    assert_eq!(lib.detail(1)?.tags, ["Blue sky"]);
    assert_eq!(ids(&mut lib, "folder:1")?, [1]);
    assert_eq!(ids(&mut lib, "collection:1")?, [1]);
    assert_eq!(ids(&mut lib, "rating:5")?, [1]);
    assert_eq!(lib.info(1)?.counts["unrated"], 0);
    manage::change(&mut lib.db, &[2], "restore")?;
    assert_eq!(lib.detail(2)?.tags, ["Blue sky"]);
    let tags = read::browse(&lib.db, &req(json!({"kind":"tag"})))?;
    assert_eq!(tags["total"], 1);
    assert_eq!(tags["items"][0]["uses"], 2);
    assert_eq!(lib.info(1)?.counts["untagged"], 0);
    assert_eq!(lib.info(1)?.counts["unorganized"], 1);
    assert!(!lib.db.prepare("PRAGMA foreign_key_check")?.exists([])?);
    Ok(())
}

#[test]
fn recently_viewed_and_replay_are_bounded_and_persistent() -> Result<()> {
    let (_dir, mut lib) = fixture(600)?;
    for batch in (1..=600).collect::<Vec<_>>().chunks(32) {
        record_views(&mut lib, batch)?;
    }
    assert_eq!(record_views(&mut lib, &[101, 102, 101])?, 512);
    for i in 0..43 {
        apply(
            &mut lib,
            json!({"action":"assign","kind":"rating","value":1+i%5}),
            &[1],
        )?;
    }
    let path = lib.root.clone();
    drop(lib);
    let mut lib = library::open(&path)?;
    assert_eq!(&ids(&mut lib, "viewed")?[..3], &[101, 102, 600]);
    assert_eq!(lib.info(1)?.counts["viewed"], 512);
    assert_eq!(
        lib.db
            .query_row("SELECT count(*) FROM edits", [], |r| r.get::<_, usize>(0))?,
        40
    );
    apply(&mut lib, json!({"action":"undo"}), &[])?;
    assert_eq!(ids(&mut lib, "rating:2")?, [1]);
    apply(
        &mut lib,
        json!({"action":"assign","kind":"favorite","value":1}),
        &[2],
    )?;
    assert!(apply(&mut lib, json!({"action":"redo"}), &[]).is_err());
    Ok(())
}

#[test]
fn edit_during_import_does_not_retarget_the_next_batch() -> Result<()> {
    let (d, mut lib) = fixture(4)?;
    let root = lib.root.clone();
    let file = d.path().join("incoming.jpg");
    fs::write(&file, include_bytes!("../../../tests/fixtures/0.jpg"))?;
    let mut edited = false;
    let result = import::run(
        &root,
        Sources::Paths(vec![file]),
        1,
        &Control::default(),
        |_| {
            if !edited {
                apply(
                    &mut lib,
                    json!({"action":"assign","kind":"tag","name":"Previous"}),
                    &[1, 2],
                )
                .unwrap();
                apply(
                    &mut lib,
                    json!({"action":"property","name":"project","description":"Sunrise"}),
                    &[1, 2],
                )
                .unwrap();
                edited = true;
            }
        },
    )?;
    assert!(edited);
    assert_eq!(result.imported, 1);
    assert_eq!(ids(&mut lib, "tag:1")?, [1, 2]);
    assert_eq!(lib.info(1)?.counts["untagged"], 3);
    assert_eq!(
        metadata::read(&lib.db, &[1, 2])?["values"]["project"],
        "Sunrise"
    );
    apply(&mut lib, json!({"action":"undo"}), &[])?;
    apply(&mut lib, json!({"action":"undo"}), &[])?;
    assert_eq!(lib.info(1)?.counts["untagged"], 5);
    Ok(())
}

#[test]
fn smart_folder_follows_live_edits_merges_and_trash() -> Result<()> {
    let (_dir, mut lib) = fixture(5)?;
    let call = |db: &Connection, r| crate::discovery::dispatch(db, r);
    apply(
        &mut lib,
        json!({"action":"assign","kind":"tag","name":"UI,UX"}),
        &[1, 2],
    )?;
    let id = call(
        &lib.db,
        json!({"action":"save","kind":"smart","name":"Picks","icon":"star","color":"#34567c","rule":{"field":"all","children":[{"field":"tag","value":"UI"},{"field":"favorite","value":"true"}]}}),
    )?;
    let matches = |lib: &library::Library| -> Result<usize> {
        Ok(call(&lib.db, json!({"action":"counts","ids":[id]}))?[0][1]
            .as_u64()
            .unwrap() as usize)
    };
    assert_eq!(matches(&lib)?, 0);
    apply(
        &mut lib,
        json!({"action":"assign","kind":"favorite","value":1}),
        &[1, 2, 3],
    )?;
    assert_eq!(matches(&lib)?, 2);
    apply(
        &mut lib,
        json!({"action":"style","kind":"tag","id":1,"name":"Interface","color":"#5678ab"}),
        &[],
    )?;
    assert_eq!(
        call(&lib.db, json!({"action":"get","id":id}))?["rule"]["children"][0]["value"],
        "Interface"
    );
    apply(
        &mut lib,
        json!({"action":"merge","kind":"tag","id":1,"value":2}),
        &[],
    )?;
    assert_eq!(
        call(&lib.db, json!({"action":"get","id":id}))?["rule"]["children"][0]["id"],
        2
    );
    assert_eq!(matches(&lib)?, 2);
    manage::change(&mut lib.db, &[2], "trash")?;
    assert_eq!(matches(&lib)?, 1);
    manage::change(&mut lib.db, &[2], "restore")?;
    assert_eq!(matches(&lib)?, 2);
    apply(
        &mut lib,
        json!({"action":"delete","kind":"tag","id":2}),
        &[],
    )?;
    apply(
        &mut lib,
        json!({"action":"assign","kind":"tag","name":"UX"}),
        &[1],
    )?;
    assert_eq!(matches(&lib)?, 0);
    call(&lib.db, json!({"action":"remove","id":id}))?;
    assert_eq!(ids(&mut lib, "all")?, [1, 2, 3, 4, 5]);
    Ok(())
}

#[test]
fn metadata_history_search_and_validation() -> Result<()> {
    let (dir, mut lib) = fixture(3)?;
    let set = |name: &str, v: &str| json!({"action":"property","name":name,"description":v});
    let lookup = |db: &Connection, v: &str| {
        db.query_row(
            "SELECT count(*) FROM search WHERE search MATCH ?",
            [v],
            |r| r.get::<_, usize>(0),
        )
    };
    apply(&mut lib, set("name", "Glow"), &[1])?;
    assert_eq!(lookup(&lib.db, "Glow")?, 1);
    assert_eq!(
        metadata::read(&lib.db, &[1])?["values"]["original"],
        "Clip 1"
    );
    apply(&mut lib, set("description", "Luminous"), &[1])?;
    apply(&mut lib, set("author", "Eileen"), &[1, 2])?;
    assert_eq!(lookup(&lib.db, "Eileen")?, 2);
    let pair = {
        let tx = lib.db.transaction()?;
        let data = properties(&tx, &[1, 2])?;
        tx.commit()?;
        data
    };
    assert_eq!(pair["membership"]["count"], 2);
    assert_eq!(pair["values"]["author"], "Eileen");
    assert!(pair["values"]["description"].is_null());
    apply(&mut lib, json!({"action":"undo"}), &[])?;
    assert_eq!(lookup(&lib.db, "Eileen")?, 0);
    apply(&mut lib, json!({"action":"redo"}), &[])?;
    assert_eq!(lookup(&lib.db, "Eileen")?, 2);
    assert!(apply(&mut lib, set("source", "javascript:evil"), &[1]).is_err());
    let mut note = set("notes", "Seascape");
    note["data"] = json!({"mark":{"type":"rectangle","x":0.5,"y":0.5,"w":0.8,"h":0.2}});
    assert!(apply(&mut lib, note.clone(), &[1]).is_err());
    note["data"]["mark"]["w"] = json!(0.2);
    apply(&mut lib, note, &[1])?;
    assert_eq!(lookup(&lib.db, "Seascape")?, 1);
    let mut f = json!({"action":"field","name":"Status","data":{"kind":"single","hidden":false,"options":["Draft","Final"]}});
    apply(&mut lib, f.clone(), &[])?;
    assert!(apply(&mut lib, set("c1", "Bogus"), &[1]).is_err());
    apply(&mut lib, set("c1", "Draft"), &[1, 2])?;
    let smart = crate::discovery::dispatch(
        &lib.db,
        json!({"action":"save","name":"Drafts","kind":"smart","color":"#7788ee","icon":"spark","rule":{"field":"custom","id":1,"value":"Draft"}}),
    )?;
    f["name"] = json!("Stage");
    f["id"] = json!(1);
    apply(&mut lib, f.clone(), &[])?;
    f["data"]["options"] = json!(["Final"]);
    assert!(apply(&mut lib, f, &[]).is_err());
    drop(lib);
    let mut lib = library::open(&dir.path().join("Studio"))?;
    assert_eq!(lookup(&lib.db, "Draft")?, 2);
    assert_eq!(
        crate::discovery::dispatch(&lib.db, json!({"action":"counts","ids":[smart]}))?[0][1],
        2
    );
    let page = lib.page(
        Query {
            scope: "all".into(),
            order: "added".into(),
            text: "author:Eileen".into(),
            rules: Some(serde_json::from_value(
                json!({"field":"custom","id":1,"value":"Draft"}),
            )?),
            ..Default::default()
        },
        0,
        80,
    )?;
    assert_eq!(page.items.len(), 2);
    apply(
        &mut lib,
        json!({"action":"field","remove":true,"data":"delete","id":1}),
        &[],
    )?;
    assert_eq!(lookup(&lib.db, "Draft")?, 0);
    assert_eq!(lookup(&lib.db, "Luminous")?, 1);
    assert!(!lib.db.prepare("PRAGMA foreign_key_check")?.exists([])?);
    Ok(())
}

#[test]
fn metadata_large_atomic_selection() -> Result<()> {
    let (_dir, mut lib) = fixture(4097)?;
    let ids: Vec<i64> = (1..=4097).collect();
    let patch = json!({"action":"property","name":"license","description":"Editorial"});
    assert!(write(&mut lib.db, &req(patch.clone()), &ids, None, |n| {
        ensure!(n < 50, "cancel");
        Ok(())
    })
    .is_err());
    assert!(!lib.db.prepare("SELECT 1 FROM properties")?.exists([])?);
    apply(&mut lib, patch, &ids)?;
    assert_eq!(
        metadata::read(&lib.db, &ids)?["values"]["license"],
        "Editorial"
    );
    apply(&mut lib, json!({"action":"undo"}), &[])?;
    assert!(!lib.db.prepare("SELECT 1 FROM properties")?.exists([])?);
    Ok(())
}
