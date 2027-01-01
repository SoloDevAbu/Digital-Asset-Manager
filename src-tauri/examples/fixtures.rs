//! Standalone development tool. Never linked into the application.
#![allow(dead_code, unused_imports)]
#[path = "../src/catalog.rs"]
mod catalog;
#[path = "../src/color.rs"]
mod color;
#[path = "../src/discovery/mod.rs"]
mod discovery;
#[path = "../src/library.rs"]
mod library;
#[path = "../src/registry.rs"]
mod registry;
#[path = "../src/storage.rs"]
mod storage;
use anyhow::{ensure, Result};
use catalog::Query;
use rusqlite::params;
use std::{fs, path::Path, time::Instant};
const NAMES: [&str; 16] = [
    "Solstice Arches",
    "Pacific Tide",
    "Forma Chair",
    "Alpine Glow",
    "Amber Study",
    "The Spiral",
    "Mist Valley",
    "Liquid Chrome",
    "Dune Road",
    "Raw Linen",
    "Tiger Lily",
    "Hill House",
    "Editions",
    "Last Light",
    "Vermilion",
    "Palm Shadow",
];
const TAGS: [&str; 6] = [
    "Architecture",
    "Nature",
    "Product",
    "Landscape",
    "Texture",
    "Editorial",
];

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().collect();
    ensure!(
        args.len() == 4,
        "Usage: fixtures NEW_DIRECTORY COUNT photos|metadata"
    );
    let target = Path::new(&args[1]);
    let count = args[2].parse::<usize>()?;
    ensure!(
        [1000, 10000, 100000, 500000].contains(&count),
        "Unsupported size"
    );
    if args[3] == "font-profile" {
        return font_profile(target, count);
    }
    if args[3] == "profile" {
        ensure!(
            target.join(".dam-fixture").is_file(),
            "Use an isolated fixture copy"
        );
        return post_rebuild(target);
    }
    ensure!(
        matches!(args[3].as_str(), "photos" | "metadata"),
        "Expected photos or metadata"
    );
    generate(target, count, args[3] == "photos")?;
    benchmark(target, count)?;
    if std::env::var_os("DAM_COLOR_FIXTURE").is_some() {
        color_profile(target, count)?;
    }
    if std::env::var_os("DAM_SEARCH_FIXTURE").is_some() {
        discovery_profile(target, count)?;
    }
    Ok(())
}

// Match the WebView workload after all edits and the transactional rebuild.
// Force fresh views, retain SQLite's real page cache, and check page stability.
fn post_rebuild(target: &Path) -> Result<()> {
    let mut lib = library::open(target)?;
    for term in [
        "solstice",
        "arch",
        "amber",
        "*stice*",
        "solstice ext:jpg rating:>=4",
        "type:image width:>=3840 size:>5MB rating:>=4",
    ] {
        let query = Query {
            scope: "all".into(),
            order: "added".into(),
            relevance: true,
            text: term.into(),
            ..Default::default()
        };
        let mut trials = vec![];
        let mut first = None;
        for _ in 0..12 {
            lib.view = None;
            let start = Instant::now();
            let page = lib.page(query.clone(), 0, 80)?;
            let sql = start.elapsed();
            let data = serde_json::to_vec(&page)?;
            trials.push((sql, start.elapsed() - sql));
            ensure!(
                first.get_or_insert(data.clone()) == &data,
                "Unstable results"
            );
        }
        let cold = trials[0].0;
        trials.sort();
        println!(
            "{term} first {cold:?} fresh p50 {:?} p95 {:?} encode at median {:?} bytes {}",
            trials[6].0,
            trials[11].0,
            trials[6].1,
            first.unwrap().len()
        );
    }
    Ok(())
}

pub fn generate(target: &Path, count: usize, photos: bool) -> Result<()> {
    ensure!(!target.try_exists()?, "Fixture destination already exists");
    let mut lib = library::create(
        target
            .parent()
            .ok_or_else(|| anyhow::anyhow!("Choose a new directory"))?,
        target
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| anyhow::anyhow!("Invalid name"))?,
    )?;
    let unique = count.min(4096);
    if photos {
        for i in 0..unique {
            let source = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join(format!("../tests/fixtures/{}.jpg", i % 16));
            fs::copy(source, target.join(format!("previews/{i}.jpg")))?;
        }
    }
    let tx = lib.db.transaction()?;
    for (i, name) in TAGS.iter().enumerate() {
        tx.execute(
            "INSERT INTO tags(id,name,normalized) VALUES(?1,?2,lower(?2))",
            params![i + 1, name],
        )?;
    }
    for (i, name) in ["Inspiration", "Photography", "Studio", "Materials"]
        .iter()
        .enumerate()
    {
        tx.execute(
            "INSERT INTO folders(id,name,rank) VALUES(?1,?2,?1)",
            params![i + 1, name],
        )?;
    }
    let now: i64 = tx.query_row("SELECT unixepoch()", [], |r| r.get(0))?;
    {
        let mut assets = tx.prepare("INSERT INTO assets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")?;
        let mut tag = tx.prepare("INSERT INTO asset_tags VALUES(?,?)")?;
        let mut star = tx.prepare("INSERT INTO favorites VALUES(?)")?;
        let mut rating = tx.prepare("INSERT INTO ratings VALUES(?,?)")?;
        let mut meta = tx.prepare("INSERT INTO metadata(asset,description) VALUES(?,?)")?;

        for i in 0..count {
            let id = i + 1;
            let art = i % 16;
            let format = ["JPG", "PNG", "WEBP", "JPG", "TIFF"][i % 5];
            let name = format!("{} {:06}.{}", NAMES[art], id, format.to_lowercase());
            let added = now - (i as i64) * 600;
            let edge = [2400, 3840, 1920, 2048, 4096, 3200, 1440][i % 7];
            let trash = id % 97 == 0;
            assets.execute(params![
                id,
                1 + i % 4,
                name,
                format!("originals/{name}"),
                format,
                edge,
                edge,
                300000 + i * 13331 % 12000000,
                added,
                added - 3600,
                added - 60,
                trash,
                photos.then_some(i % unique)
            ])?;
            let label = [0, 1, 2, 3, 2, 0, 1, 4, 3, 4, 1, 0, 5, 3, 0, 4][art];
            if id % 7 != 0 {
                tag.execute(params![id, label + 1])?;
            }
            if i % 5 == 0 {
                star.execute([id])?;
            }
            if i % 3 == 0 {
                rating.execute(params![id, 1 + (i + 3) % 5])?;
            }
            let description = format!("{} · Reference series {}", NAMES[art], 1 + i / 16);
            meta.execute(params![id, description])?;
        }
    }
    if std::env::var_os("DAM_ORG_FIXTURE").is_some() && count >= 100000 {
        tx.execute_batch("INSERT INTO folders(id,name,parent,rank,expanded)
       SELECT id,'Project '||id,CASE WHEN id>100 THEN 5+(id-101)/105 END,id,1 FROM assets WHERE id BETWEEN 5 AND 10000;
       UPDATE folders SET expanded=1;
       INSERT INTO collections(id,name,parent,rank,expanded) SELECT id,name,parent,rank,expanded FROM folders ORDER BY id;
       INSERT INTO tags(id,name,normalized) SELECT id,'Keyword '||id,'keyword '||id FROM assets WHERE id BETWEEN 7 AND 50000;
       INSERT INTO asset_tags SELECT id,7+(id+i*997)%49994 FROM assets CROSS JOIN (SELECT 1 AS i UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4);")?;
    }
    tx.execute_batch("
 INSERT INTO positions SELECT 'added',row_number() OVER (ORDER BY added DESC,id DESC)-1,id FROM assets WHERE trashed=0;
 INSERT INTO positions SELECT 'name',row_number() OVER (ORDER BY name COLLATE NOCASE,id)-1,id FROM assets WHERE trashed=0;
 INSERT INTO positions SELECT 'untagged',pos,asset FROM positions p WHERE ordering='added' AND NOT EXISTS(SELECT 1 FROM asset_tags t WHERE t.asset=p.asset);
 UPDATE counts SET total=(SELECT count(*) FROM assets WHERE trashed=0) WHERE scope='all';
 UPDATE counts SET total=(SELECT count(*) FROM assets WHERE trashed=1) WHERE scope='trash';
 UPDATE counts SET total=(SELECT count(*) FROM positions WHERE ordering='untagged') WHERE scope='untagged';
 INSERT INTO counts SELECT 'format:'||format,count(*) FROM assets WHERE trashed=0 GROUP BY format;
 INSERT INTO search(rowid,name,tags,description,asset)
 SELECT row_number() OVER (ORDER BY trashed,added DESC,a.id DESC),a.name,
 (SELECT group_concat(t.name,' ') FROM asset_tags at JOIN tags t ON t.id=at.tag WHERE at.asset=a.id),m.description,a.id
 FROM assets a LEFT JOIN metadata m ON m.asset=a.id;
 INSERT INTO archived(rowid,name,tags,description,asset,pos,untagged) SELECT asset,name,tags,description,asset,-asset-1,-asset-1 FROM search WHERE rowid>(SELECT total FROM counts WHERE scope='all');
 DELETE FROM search WHERE rowid>(SELECT total FROM counts WHERE scope='all');
 INSERT INTO search(search) VALUES('optimize');
 ANALYZE;")?;
    let used = || {
        tx.query_row(
            "SELECT (page_count-freelist_count)*4096 FROM pragma_page_count,pragma_freelist_count",
            [],
            |r| r.get::<_, i64>(0),
        )
    };
    let prior = used()?;
    let start = Instant::now();
    tx.execute_batch(
        "INSERT INTO name_parts(rowid,name) SELECT id,name FROM assets;
    INSERT INTO name_parts(name_parts) VALUES('optimize');",
    )?;
    discovery::flush(&tx)?;
    println!(
        "additional FTS {} bytes, built in {:?}",
        used()? - prior,
        start.elapsed()
    );
    tx.commit()?;
    fs::File::create_new(target.join(".dam-fixture"))?;
    Ok(())
}

fn benchmark(target: &Path, count: usize) -> Result<()> {
    let start = Instant::now();
    let mut lib = library::open(target)?;
    let info = lib.info(1)?;
    let all = Query {
        scope: "all".into(),
        order: "added".into(),
        ..Default::default()
    };
    let page = lib.page(all.clone(), 0, 80)?;
    assert_eq!(info.counts["all"] as usize, page.total);
    println!("{count} open+info+80 {:?}", start.elapsed());
    for (sql, values) in [
        (catalog::RANGE, vec!["added", "99000", "80"]),
        (catalog::SEARCH, vec!["arch*", "100000"]),
    ] {
        let mut stmt = lib.db.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
        for r in stmt.query_map(rusqlite::params_from_iter(values), |r| {
            r.get::<_, String>(3)
        })? {
            println!("{}", r?);
        }
    }
    let mut jumps = vec![];
    for i in 0..500 {
        let now = Instant::now();
        let page = lib.page(all.clone(), (i * 7919) % (page.total - 80), 80)?;
        assert_eq!(page.items.len(), 80);
        jumps.push(now.elapsed());
    }
    jumps.sort();
    println!("jump p50 {:?}, p95 {:?}", jumps[250], jumps[475]);
    for term in [
        "arch",
        "solstice arches",
        "000012",
        "Nature",
        "nohit",
        "JPG",
    ] {
        let now = Instant::now();
        let result = lib.page(
            Query {
                text: term.into(),
                ..all.clone()
            },
            0,
            80,
        )?;
        println!("{term} {} {:?}", result.total, now.elapsed());
    }
    for (order, group) in [
        ("bytes", ""),
        ("modified", ""),
        ("ratio", ""),
        ("added", "format"),
        ("name", "bytes"),
        ("added", "added"),
        ("modified", "modified"),
    ] {
        let now = Instant::now();
        let query = Query {
            order: order.into(),
            group: group.into(),
            direction: "desc".into(),
            ..all.clone()
        };
        let first = lib.page(query.clone(), 0, 80)?;
        let elapsed = now.elapsed();
        let now = Instant::now();
        let last = lib.page(query, first.total - 80, 80)?;
        println!(
            "sort {order}, group {group:?}, groups {} initial {elapsed:?} cached {:?}",
            first.groups.len(),
            now.elapsed()
        );
        assert_eq!(last.items.len(), 80);
        if !group.is_empty() {
            assert_eq!(first.groups.iter().map(|g| g.1).sum::<usize>(), first.total);
        }
    }
    Ok(())
}

#[test]
fn large_library_ranges_and_fts_match_their_assets() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("Synthetic");
    generate(&root, 100000, false)?;
    let mut db = library::open(&root)?;
    let all = Query {
        scope: "all".into(),
        order: "added".into(),
        ..Default::default()
    };
    let info = db.info(1)?;
    let n = info.counts["all"] as usize;
    assert_eq!(n, 100000 - 100000 / 97);
    assert_eq!(db.page(all.clone(), n - 1, 80)?.items[0].id, 100000);
    assert_eq!(db.page(all.clone(), 0, 80)?.items[0].id, 1);
    assert!(db.page(all.clone(), 0, 161).is_err());
    let page = db.page(
        Query {
            text: "000098".into(),
            ..all.clone()
        },
        0,
        80,
    )?;
    assert_eq!(page.items[0].id, 98);
    let trash = Query {
        text: "000097".into(),
        scope: "trash".into(),
        ..all.clone()
    };
    assert_eq!(db.page(trash, 0, 80)?.items[0].id, 97);
    let folder = Query {
        scope: "folder:2".into(),
        order: "name".into(),
        text: "pacific".into(),
        ..all.clone()
    };
    assert!(db.page(folder, 0, 80)?.total > 0);
    let selection = catalog::RangeSelection {
        query: all.clone(),
        total: n,
        revision: 0,
        ranges: vec![(0, 6), (7, n)],
    };
    let selected = db.resolve(selection)?;
    assert_eq!(selected.len(), n - 1);
    assert_eq!(selected[6], 8);
    let grouped = Query {
        group: "format".into(),
        order: "bytes".into(),
        direction: "desc".into(),
        ..all.clone()
    };
    let first = db.page(grouped.clone(), 0, 80)?;
    assert!(first
        .items
        .windows(2)
        .all(|w| w[0].format == w[1].format && w[0].bytes >= w[1].bytes));
    assert_eq!(first.groups.iter().map(|g| g.1).sum::<usize>(), n);
    let last = db.page(grouped, n - 1, 80)?;
    assert_eq!(last.items[0].format, first.groups.last().unwrap().0);
    let plan: String = db.db.query_row(
        &format!("EXPLAIN QUERY PLAN {}", catalog::RANGE),
        params!["added", 80000, 80],
        |r| r.get(3),
    )?;
    assert!(plan.contains("PRIMARY KEY"));
    Ok(())
}

// CI asserts correctness, workload sizes and plan shape. Keep latencies diagnostic.
fn discovery_profile(target: &Path, n: usize) -> Result<()> {
    use serde_json::json;
    let mut lib = library::open(target)?;
    let links: i64 = lib
        .db
        .query_row("SELECT count(*) FROM asset_tags", [], |r| r.get(0))?;
    assert!(links >= 4 * n as i64);
    lib.db.execute_batch(r#"WITH RECURSIVE x(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM x WHERE i<1024)
    INSERT INTO discoveries(kind,name,category,icon,color,position,version,rule)
    SELECT 'smart','Keyword '||i,'References','spark','#8371e6',i,1,json_object('field','all','children',json_array(json_object('field','tag','value','Keyword '||(i+6)))) FROM x;"#)?;
    let call = |db: &rusqlite::Connection, v| discovery::dispatch(db, v);
    let many = json!({"action":"counts","ids":(1..=12).collect::<Vec<_>>()});
    let suggest = json!({"action":"suggest","text":"key","limit":20});
    let sample = |label: &str, mut test: Box<dyn FnMut() -> Result<usize> + '_>| -> Result<()> {
        let mut values = Vec::new();
        let mut size = 0;
        for _ in 0..20 {
            let start = Instant::now();
            size = test()?;
            values.push(start.elapsed())
        }
        values.sort();
        println!(
            "{n} {label} p50 {:?} p95 {:?} payload {size} B",
            values[10], values[18]
        );
        Ok(())
    };
    for (name, q) in [("suggest", suggest), ("counts", many)] {
        sample(
            name,
            Box::new(|| {
                let v = call(&lib.db, q.clone())?;
                if name == "counts" {
                    assert_eq!(v.as_array().unwrap().len(), 12)
                } else {
                    assert!(!v["options"].as_array().unwrap().is_empty())
                }
                Ok(serde_json::to_vec(&v)?.len())
            }),
        )?;
    }
    for (sql, index) in [
        (
            "SELECT rowid FROM name_parts WHERE name_parts MATCH 'abc'",
            "VIRTUAL TABLE INDEX",
        ),
        ("SELECT asset FROM asset_tags WHERE tag=11", "tag_assets"),
        (
            "SELECT id FROM assets WHERE trashed=0 AND width>=3840",
            "by_width",
        ),
        (
            "SELECT id FROM assets WHERE trashed=0 AND name='photo' COLLATE NOCASE",
            "by_name",
        ),
    ] {
        let plan: String = lib
            .db
            .query_row(&format!("EXPLAIN QUERY PLAN {sql}"), [], |r| r.get(3))?;
        assert!(plan.contains(index), "{plan}");
        println!("{plan}");
    }
    let base = Query {
        scope: "all".into(),
        order: "added".into(),
        relevance: true,
        ..Default::default()
    };
    let nested = json!({"field":"all","children":[{"field":"any","children":[{"field":"tag","value":"Keyword 997"},{"field":"tag","value":"Keyword 998"}]},{"field":"size","op":"gt","value":"1KB"}]});
    for (label, text) in [
        ("exact", "name:\"Solstice Arches 000001.jpg\""),
        ("prefix", "sols"),
        ("partial", "*stice*"),
        ("combined", "solstice ext:jpg rating:>=4"),
        ("filter", "type:image width:>=3840 size:>5MB rating:>=4"),
        ("tag", "tag:\"Keyword 997\""),
        ("nested", ""),
    ] {
        let q = Query {
            text: text.into(),
            rules: if text.is_empty() {
                Some(serde_json::from_value(nested.clone())?)
            } else {
                None
            },
            ..base.clone()
        };
        sample(
            label,
            Box::new(|| {
                lib.view = None;
                let p = lib.page(q.clone(), 0, 80)?;
                ensure!(p.total > 0, "No results for {label}");
                Ok(serde_json::to_vec(&p)?.len())
            }),
        )?;
    }
    let q = Query {
        text: "width:>=100".into(),
        ..base.clone()
    };
    let p = lib.page(q.clone(), 0, 80)?;
    let last = lib.page(q.clone(), p.total - 1, 80)?;
    assert_eq!(last.items.len(), 1);
    let start = Instant::now();
    let ids = lib.resolve(catalog::RangeSelection {
        query: q,
        revision: p.revision,
        ranges: vec![(0, p.total)],
        total: p.total,
    })?;
    assert_eq!(ids.len(), p.total);
    assert_eq!(last.items[0].id, *ids.last().unwrap());
    println!("select-all {} {:?}", ids.len(), start.elapsed());
    lib.db.progress_handler(1000, Some(|| true))?;
    let err = lib.page(
        Query {
            text: "size:>1".into(),
            ..base.clone()
        },
        0,
        80,
    );
    lib.db.progress_handler(0, None::<fn() -> bool>)?;
    assert!(err.is_err());
    let start = Instant::now();
    let tx = lib.db.transaction()?;
    tx.execute_batch("UPDATE metadata SET description='Bulk changed' WHERE asset<=10000")?;
    discovery::flush(&tx)?;
    tx.execute_batch("UPDATE sequence SET revision=revision+1")?;
    tx.commit()?;
    println!("10000 metadata updates {:?}", start.elapsed());
    let q = Query {
        text: "Bulk".into(),
        ..base
    };
    let start = Instant::now();
    assert_eq!(lib.page(q.clone(), 0, 80)?.total, 10000 - 10000 / 97);
    println!("post-edit search {:?}", start.elapsed());
    let tx = lib.db.transaction()?;
    tx.execute_batch(
        "INSERT INTO fields VALUES(1,'Review','text','[]',0,0);
    INSERT INTO properties SELECT id,'c1',1,'Curated','Curated' FROM assets WHERE id<=10000;
    UPDATE sequence SET revision=revision+1",
    )?;
    discovery::flush(&tx)?;
    tx.commit()?;
    let custom = Query {
        rules: Some(serde_json::from_value(
            json!({"field":"custom","id":1,"value":"Curated"}),
        )?),
        text: String::new(),
        ..q.clone()
    };
    let start = Instant::now();
    assert_eq!(lib.page(custom.clone(), 0, 80)?.total, 10000 - 10000 / 97);
    println!("custom indexed selection {:?}", start.elapsed());
    assert_eq!(
        lib.page(
            Query {
                text: "Curated".into(),
                ..q.clone()
            },
            0,
            80
        )?
        .total,
        10000 - 10000 / 97
    );
    let start = Instant::now();
    let tx = lib.db.transaction()?;
    call(&tx, json!({"action":"rebuild"}))?;
    tx.commit()?;
    assert_eq!(lib.page(custom, 0, 80)?.total, 10000 - 10000 / 97);
    assert_eq!(lib.page(q, 0, 80)?.total, 10000 - 10000 / 97);
    println!(
        "{n} {links} relationships, rebuild + verify {:?}, discovery passed",
        start.elapsed()
    );
    Ok(())
}

// Varied patches, gradients, neutrals and translucent edges. Keep this
// opt-in so the baseline discovery fixture still measures an empty color index.
fn color_profile(target: &Path, n: usize) -> Result<()> {
    if n <= 10000 {
        let start = Instant::now();
        let mut samples = Vec::new();
        for i in 0..n as u32 {
            let seed = i.wrapping_mul(2654435761);
            let img = image::RgbaImage::from_fn(64, 64, |x, y| {
                let p = seed.rotate_left((x / 16) * 5);
                let r = (p as u8).saturating_add(y as u8);
                let g = if i % 8 == 0 { r } else { (p >> 8) as u8 };
                let b = if i % 8 == 0 { r } else { (p >> 16) as u8 };
                image::Rgba([r, g, b, if i % 5 == 0 { (x * 4) as u8 } else { 255 }])
            });
            let t = Instant::now();
            let a = color::analyze(&img)?;
            samples.push(t.elapsed());
            assert_eq!(a.colors.iter().map(|c| c.1).sum::<i32>(), 10000);
        }
        samples.sort();
        println!(
            "{n} extraction {:?} p50 {:?} p95 {:?}",
            start.elapsed(),
            samples[n / 2],
            samples[n * 95 / 100]
        );
        return Ok(());
    }
    let mut lib = library::open(target)?;
    let size = |db: &rusqlite::Connection| -> Result<i64> {
        Ok(db.query_row(
            "SELECT page_count*page_size FROM pragma_page_count, pragma_page_size",
            [],
            |r| r.get(0),
        )?)
    };
    let before = size(&lib.db)?;
    // Construction only. Restore the normal cache before measuring discovery.
    lib.db.execute_batch("PRAGMA cache_size=-131072")?;
    let start = Instant::now();
    for first in (1..=n).step_by(1000) {
        let tx = lib.db.transaction()?;
        for id in first..(first + 1000) {
            let mut seed = (id as u32).wrapping_mul(2654435761);
            let gray = id % 11 == 0;
            let colors = [3400, 2100, 1500, 1000, 750, 550, 400, 300]
                .into_iter()
                .enumerate()
                .map(|(slot, coverage)| {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    let rgb = if gray || slot == 7 {
                        (seed >> 24) * 0x10101
                    } else if slot == 0 && id % 7 == 0 {
                        0x2563eb
                    } else {
                        seed >> 8
                    };
                    (rgb, coverage)
                })
                .collect();
            color::store(
                &tx,
                id as i64,
                "1729010100123456789-198237",
                Some(&color::Analysis {
                    colors,
                    brightness: (seed % 101) as i32,
                    saturation: if gray { 0 } else { ((seed >> 8) % 101) as i32 },
                    gray,
                    warmth: if gray {
                        0
                    } else if seed % 2 == 0 {
                        1
                    } else {
                        -1
                    },
                }),
            )?;
        }
        tx.commit()?;
    }
    println!(
        "{n} color rows {} swatches in {:?}, overhead {} bytes",
        n * 8,
        start.elapsed(),
        size(&lib.db)? - before
    );
    lib.db
        .execute_batch("PRAGMA cache_size=-8192;PRAGMA shrink_memory")?;
    let mut explain=lib.db.prepare("EXPLAIN QUERY PLAN SELECT asset FROM swatches WHERE cell IN (1,2) AND l BETWEEN 380 AND 500")?;
    let plan: String = explain.query_row([], |r| r.get(3))?;
    assert!(plan.contains("color_cells"));
    println!("{plan}");
    drop(explain);
    for (name, text) in [
        ("single", "color:#ff5733"),
        ("brand", "dominant:#2563EB"),
        ("multi", "color:#2563EB color:#B6378C"),
        ("palette", "palette:#2563EB@3400,#B6378C@2100,#F2F2F2@300"),
        ("neutral", "color:#ffffff"),
        ("combined", "color:#2563EB tag:Architecture width:>100"),
    ] {
        let mut times = vec![];
        let mut hits = 0;
        for _ in 0..12 {
            lib.view = None;
            let t = Instant::now();
            let p = lib.page(
                Query {
                    scope: "all".into(),
                    order: "added".into(),
                    text: text.into(),
                    ..Default::default()
                },
                0,
                80,
            )?;
            times.push(t.elapsed());
            hits = p.total;
        }
        times.sort();
        println!(
            "{n} {name} {hits} hits p50 {:?} p95 {:?}",
            times[6], times[11]
        );
        ensure!(hits > 0, "No hits for {name}");
    }
    Ok(())
}

// Time a real, closed catalog produced by the native font workload. Force
// fresh plans while preserving the ordinary catalog and OS page caches.
fn font_profile(target: &Path, count: usize) -> Result<()> {
    ensure!(
        target.join(".dam-fixture").is_file(),
        "Use an isolated fixture copy"
    );
    let mut lib = library::open(target)?;
    let indexed: usize =
        lib.db
            .query_row("SELECT count(*) FROM font_faces WHERE version=1", [], |r| {
                r.get(0)
            })?;
    ensure!(
        matches!(count, 1000 | 10000) && indexed == count,
        "Wrong indexed font count"
    );
    for (text, expected) in [
        ("", count),
        ("family:\"Fixture 0042\"", 4),
        ("weight:>=700 mono:true", count / 4),
        ("script:Latin variable:false", count),
        ("character:A", count),
    ] {
        let query = Query {
            scope: "fonts".into(),
            order: "added".into(),
            group: "family".into(),
            text: text.into(),
            ..Default::default()
        };
        let mut times = vec![];
        for _ in 0..20 {
            lib.view = None;
            let start = Instant::now();
            let page = lib.page(query.clone(), 0, 80)?;
            times.push(start.elapsed());
            ensure!(
                page.total == expected
                    && page.groups.iter().map(|g| g.1).sum::<usize>() == expected,
                "Wrong count for {text}"
            );
            if text.is_empty() {
                assert_eq!(page.groups.len(), count / 4)
            }
        }
        times.sort();
        println!(
            "{count} fonts {text:?} p50 {:?} p95 {:?} peak {:?}",
            times[10], times[18], times[19]
        );
    }
    Ok(())
}
