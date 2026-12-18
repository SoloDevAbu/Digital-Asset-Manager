use crate::{import::commit::bump, storage};
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::path::Path;

fn visibility(db: &Connection, id: i64, restore: bool) -> Result<()> {
    let (format,folder,star,tagless):(String,Option<i64>,bool,bool)=db.query_row(
 "SELECT format,folder,EXISTS(SELECT 1 FROM favorites WHERE asset=?1),NOT EXISTS(SELECT 1 FROM asset_tags WHERE asset=?1) FROM assets WHERE id=?1 AND trashed=?2",params![id,restore],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).context("Selection changed")?;
    let delta = if restore { 1 } else { -1 };
    if restore {
        let (pos, untagged): (i64, Option<i64>) = db.query_row(
            "SELECT pos,untagged FROM archived WHERE rowid=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        db.execute(
            "INSERT INTO positions VALUES('added',?,?)",
            params![pos, id],
        )?;
        if tagless {
            db.execute(
                "INSERT INTO positions VALUES('untagged',?,?)",
                params![untagged.unwrap_or(pos), id],
            )?;
        }
        db.execute("INSERT INTO search(rowid,name,tags,description,asset) SELECT pos+1,name,tags,description,asset FROM archived WHERE rowid=?",[id])?;
        db.execute("DELETE FROM archived WHERE rowid=?", [id])?;
    } else {
        let pos: i64 = db.query_row(
            "SELECT pos FROM positions WHERE ordering='added' AND asset=?",
            [id],
            |r| r.get(0),
        )?;
        db.execute("INSERT INTO archived(rowid,name,tags,description,asset,pos,untagged) SELECT asset,name,tags,description,asset,?1,(SELECT pos FROM positions WHERE ordering='untagged' AND asset=?2) FROM search WHERE rowid=?1+1",params![pos,id])?;
        ensure!(
            db.execute("DELETE FROM search WHERE rowid=?", [pos + 1])? == 1,
            "Missing search entry"
        );
        db.execute("DELETE FROM positions WHERE asset=?", [id])?;
    }
    db.execute(
        "UPDATE assets SET trashed=? WHERE id=?",
        params![!restore, id],
    )?;
    bump(db, "all", delta)?;
    bump(db, "trash", -delta)?;
    bump(db, &format!("format:{format}"), delta)?;
    if star {
        bump(db, "favorites", delta)?;
    }
    if tagless {
        bump(db, "untagged", delta)?;
    }
    if let Some(f) = folder {
        bump(db, &format!("folder:{f}"), delta)?;
    }
    db.execute("UPDATE counts SET total=total+? WHERE scope IN (SELECT 'tag:'||tag FROM asset_tags WHERE asset=?)",params![delta,id])?;
    Ok(())
}

pub fn change(db: &mut Connection, ids: &[i64], action: &str) -> Result<()> {
    ensure!(
        !ids.is_empty() && ids.len() <= 1_000_000,
        "Select up to 1,000,000 assets"
    );
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for &id in ids {
        match action {
            "restore" | "trash" => visibility(&tx, id, action == "restore")?,
            "favorite" => {
                tx.execute("INSERT OR IGNORE INTO favorites VALUES(?)", [id])?;
            }
            "unfavorite" => {
                tx.execute("DELETE FROM favorites WHERE asset=?", [id])?;
            }
            _ => anyhow::bail!("Unknown action"),
        }
    }
    if matches!(action, "restore" | "trash") {
        tx.execute(
            "INSERT OR IGNORE INTO preferences VALUES('dynamic','1')",
            [],
        )?;
    }
    tx.execute("UPDATE sequence SET revision=revision+1", [])?;
    tx.commit()?;
    Ok(())
}

pub fn purge(root: &Path, db: &mut Connection, ids: &[i64], empty: bool) -> Result<()> {
    ensure!(
        empty || (!ids.is_empty() && ids.len() <= 1_000_000),
        "Select up to 1,000,000 trashed assets"
    );
    let mut chunks = ids.chunks(64);
    loop {
        let batch = if empty {
            db.prepare("SELECT id FROM assets WHERE trashed=1 LIMIT 64")?
                .query_map([], |r| r.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        } else {
            chunks.next().unwrap_or_default().to_owned()
        };
        if batch.is_empty() {
            break;
        }
        for &id in &batch {
            let entry:Option<(String,String,String)>=db.query_row("SELECT digest,ext,path FROM managed JOIN assets ON asset=id WHERE id=? AND trashed=1",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
            if let Some((hash, ext, path)) = entry {
                ensure!(
                    path == storage::relative(&hash, &ext)?,
                    "Invalid managed path"
                );
                let p = storage::target(root, &hash, &ext, false)?;
                if p.try_exists()? {
                    storage::verify(&p, &hash)?;
                }
            }
        }
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        for &id in &batch {
            tx.execute(
                "INSERT INTO pending SELECT digest,ext FROM managed WHERE asset=?",
                [id],
            )?;
            tx.execute("UPDATE counts SET total=total-coalesce((SELECT bytes FROM assets JOIN managed ON id=asset WHERE id=?),0) WHERE scope='bytes'",[id])?;
            ensure!(
                tx.execute("DELETE FROM assets WHERE id=? AND trashed=1", [id])? == 1,
                "Only trashed assets can be deleted"
            );
            tx.execute("DELETE FROM archived WHERE rowid=?", [id])?;
            crate::thumbnails::forget(root, &tx, id)?;
        }
        bump(&tx, "trash", -(batch.len() as i64))?;
        tx.execute("UPDATE sequence SET revision=revision+1", [])?;
        tx.commit()?;
        storage::cleanup(root, db)?;
    }
    Ok(())
}
pub fn launch(path: &Path, reveal: bool) -> Result<()> {
    use std::process::Command;
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        if reveal {
            c.arg("-R");
        }
        c.arg(path);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("explorer.exe");
        if reveal {
            c.arg("/select,");
        }
        c.arg(path);
        c
    };
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(if reveal {
            path.parent().context("Missing directory")?
        } else {
            path
        });
        c
    };
    let mut child = cmd.spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}
