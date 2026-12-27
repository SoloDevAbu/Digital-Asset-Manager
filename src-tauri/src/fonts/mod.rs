pub mod commands;
mod container;
mod parse;
use anyhow::{ensure, Result};
pub use parse::{load, parse, FaceInfo};
use rusqlite::{params, Connection};
use std::sync::Mutex;
pub static GATE: Mutex<()> = Mutex::new(());
pub const VERSION: i64 = 1;
pub fn store(db: &Connection, id: i64, face: Option<&FaceInfo>) -> Result<()> {
    let Some(f) = face else {
        db.execute(
            "INSERT OR REPLACE INTO font_faces(asset,version) VALUES(?,?)",
            params![id, -VERSION],
        )?;
        return Ok(());
    };
    let data = serde_json::to_string(f)?;
    ensure!(data.len() <= 512 * 1024, "Excessive font details");
    db.prepare_cached("INSERT OR REPLACE INTO font_faces(asset,version,family,style,weight,variable,mono,designer,manufacturer,details) VALUES(?,?,?,?,?,?,?,?,?,?)")?.execute(params![id,VERSION,f.family,f.style,f.weight,!f.axes.is_empty(),f.mono,f.designer,f.manufacturer,data])?;
    let mut s = db.prepare_cached("INSERT INTO font_scripts VALUES(?,?)")?;
    for script in &f.scripts {
        s.execute(params![id, script])?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    const TTF: &[u8] = include_bytes!("../../../tests/fonts/Roboto.ttf");
    #[test]
    fn formats() -> Result<()> {
        let expected: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../../tests/font-data.json"))?;
        for (idx, bytes) in [
            TTF,
            include_bytes!("../../../tests/fonts/RobotoItalic.woff2"),
            include_bytes!("../../../tests/fonts/RobotoMono.woff"),
            include_bytes!("../../../tests/fonts/Serif.otf"),
        ]
        .into_iter()
        .enumerate()
        {
            let f = parse(bytes, &|| Ok(()))?;
            assert_eq!(serde_json::to_value(&f)?, expected[idx]);
            assert!(f.scripts.contains("Latin") && f.characters > 200);
            assert!(!f.features.is_empty());
            if f.family.contains("Roboto") {
                assert!(f.axes.iter().any(|a| a.tag == "wght"));
                assert!(f.scripts.contains("Cyrillic"));
            }
            if bytes.starts_with(b"wOFF") {
                assert_eq!(f.mono, Some(true))
            }
            if bytes.starts_with(b"wOF2") {
                assert!(f.style.contains("Italic"))
            }
        }
        Ok(())
    }
    #[test]
    fn invalid() {
        for bytes in [
            TTF,
            include_bytes!("../../../tests/fonts/RobotoItalic.woff2"),
            include_bytes!("../../../tests/fonts/RobotoMono.woff"),
        ] {
            for len in [0, 6, 14, 44, 80, 512] {
                assert!(parse(&bytes[..len], &|| Ok(())).is_err())
            }
            assert!(parse(bytes, &|| anyhow::bail!("cancelled")).is_err());
        }
        assert!(parse(&vec![0; container::INPUT + 1], &|| Ok(())).is_err());
    }
}

#[cfg(test)]
mod catalog_tests {
    use super::*;
    use crate::{catalog::Query, library};
    #[test]
    fn migration_and_search() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let lib = library::create(dir.path(), "Local")?;
        let root = lib.root.clone();
        lib.db.execute_batch("DROP TABLE board_items; DROP TABLE boards; DROP TABLE image_recipes; DROP TABLE image_lineage; DROP TRIGGER font_identity;DROP TABLE font_scripts;DROP TABLE font_faces;PRAGMA user_version=8;CREATE TABLE font_scripts(conflict)")?;
        drop(lib);
        assert!(library::open(&root).is_err());
        let db = library::writer(&root)?;
        assert_eq!(
            db.query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))?,
            8
        );
        assert!(db.prepare("SELECT * FROM font_faces").is_err());
        db.execute_batch("DROP TABLE font_scripts")?;
        drop(db);
        let mut lib = library::open(&root)?;
        let tx = lib.db.transaction()?;
        tx.execute_batch("INSERT INTO assets(id,name,path,format,width,height,bytes,added,created,modified) VALUES(1,'Specimen','tt','TTF',0,0,5,1,1,1); INSERT INTO managed VALUES(1,'test','ttf','font/ttf','ready'); INSERT INTO favorites VALUES(1);INSERT INTO ratings VALUES(1,5)")?;
        let face = parse(
            include_bytes!("../../../tests/fonts/Roboto.ttf"),
            &|| Ok(()),
        )?;
        store(&tx, 1, Some(&face))?;
        tx.commit()?;
        drop(lib);
        let mut lib = library::open(&root)?;
        let mut q = Query {
            scope: "fonts".into(),
            order: "added".into(),
            group: "family".into(),
            ..Default::default()
        };
        for text in [
            "family:Roboto type:font ext:ttf",
            "weight:>=400 variable:true mono:false style:Regular",
            "script:Greek character:Ω",
            "favorite:true rating:>=4 character:U+0041",
        ] {
            q.text = text.into();
            let page = lib.page(q.clone(), 0, 80)?;
            assert_eq!(page.groups, vec![("Roboto".into(), 1)], "{text}");
        }
        q.text.clear();
        q.rules = Some(serde_json::from_value(
            serde_json::json!({"field":"all","children":[{"field":"variable","value":"true"},{"field":"any","children":[{"field":"script","value":"Greek"},{"field":"family","value":"Unknown"}]}]}),
        )?);
        assert_eq!(lib.page(q.clone(), 0, 80)?.total, 1);
        q.text = "character:漢".into();
        assert_eq!(lib.page(q, 0, 80)?.total, 0);
        lib.db
            .execute_batch("UPDATE managed SET digest='changed'")?;
        assert_eq!(
            lib.db
                .query_row("SELECT count(*) FROM font_scripts", [], |r| r
                    .get::<_, i32>(0))?,
            0
        );
        Ok(())
    }
}
