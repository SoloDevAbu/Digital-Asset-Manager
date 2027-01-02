//! Short-lived cancellation on a reusable SQLite connection. Connections
//! opened exclusively for a single job instead drop their hooks on close.
use anyhow::{ensure, Context, Result};
use rusqlite::Connection;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

// Run *all* cleanup steps. Keep the operation as the source error even
// when releasing more than one piece of connection state fails.
fn cleanup<T>(result: Result<T>, step: Result<()>) -> Result<T> {
    match (result, step) {
        (result, Ok(())) => result,
        (Ok(_), Err(error)) => Err(error),
        (Err(error), Err(next)) => Err(error.context(format!("Cleanup also failed ({next:#})"))),
    }
}

fn finish<T>(
    db: &mut Connection,
    mapped: bool,
    result: Result<T>,
    remove: impl FnOnce(&mut Connection) -> rusqlite::Result<()>,
) -> Result<T> {
    let mut result = cleanup(result, remove(db).context("Removing progress handler"));
    if !db.is_autocommit() {
        result = cleanup(
            result,
            db.execute_batch("ROLLBACK").context("Rolling back read"),
        );
    }
    if mapped {
        result = cleanup(
            result,
            db.execute_batch("PRAGMA mmap_size=0")
                .context("Releasing mapped window"),
        );
    }
    result
}

// page_at needs mutable access to the library as well as its connection.
// Never take ownership of a transaction already held by a caller.
pub fn scoped<D, T>(
    owner: &mut D,
    connection: fn(&mut D) -> &mut Connection,
    interval: i32,
    mapped: bool,
    cancelled: impl Fn() -> bool + Send + 'static,
    work: impl FnOnce(&mut D) -> Result<T>,
) -> Result<T> {
    ensure!(
        connection(owner).is_autocommit(),
        "Catalog transaction in progress"
    );
    let enabled = Arc::new(AtomicBool::new(true));
    let flag = enabled.clone();
    let result = (|| {
        let db = connection(owner);
        // Install first so a registration failure cannot leave a mapping.
        db.progress_handler(
            interval,
            Some(move || flag.load(Ordering::Relaxed) && cancelled()),
        )?;
        if mapped {
            db.execute_batch("PRAGMA mmap_size=1073741824")?;
        }
        work(owner)
    })();
    // Even if SQLite cannot remove a hook, it must not interrupt ROLLBACK,
    // the mapping reset or the next operation on this connection.
    enabled.store(false, Ordering::Relaxed);
    finish(connection(owner), mapped, result, |db| {
        db.progress_handler(0, None::<fn() -> bool>)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const LONG: &str = "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<5000) SELECT sum(x) FROM n";

    fn check(db: &Connection) -> Result<()> {
        assert!(db.is_autocommit());
        assert_eq!(
            db.query_row("PRAGMA mmap_size", [], |r| r.get::<_, i64>(0))?,
            0
        );
        assert_eq!(db.query_row(LONG, [], |r| r.get::<_, i64>(0))?, 12_502_500);
        assert_eq!(
            db.query_row("SELECT count(*) FROM t", [], |r| r.get::<_, i64>(0))?,
            0
        );
        Ok(())
    }

    #[test]
    fn interrupted_and_failed_reads_leave_connection_reusable() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = Connection::open(dir.path().join("read.sqlite"))?;
        db.execute_batch("CREATE TABLE t(x)")?;
        for interrupt in [false, true] {
            let stop = Arc::new(AtomicBool::new(false));
            let flag = stop.clone();
            let err = scoped(
                &mut db,
                |db| db,
                1,
                true,
                move || flag.load(Ordering::Relaxed),
                |db| {
                    db.execute_batch("BEGIN; INSERT INTO t VALUES(1)")?;
                    stop.store(interrupt, Ordering::Relaxed);
                    db.query_row(
                        if interrupt {
                            LONG
                        } else {
                            "SELECT * FROM missing"
                        },
                        [],
                        |_| Ok(()),
                    )?;
                    Ok(())
                },
            )
            .unwrap_err();
            assert!(
                err.to_string()
                    .contains(if interrupt { "interrupt" } else { "missing" }),
                "{err:#}"
            );
            check(&db)?;
        }
        Ok(())
    }

    #[test]
    fn failed_unregistration_does_not_skip_rollback_or_reset() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = Connection::open(dir.path().join("read.sqlite"))?;
        db.execute_batch("CREATE TABLE t(x)")?;
        for result in [Ok(()), Err(anyhow::anyhow!("original query error"))] {
            let failed = result.is_err();
            db.execute_batch("PRAGMA mmap_size=1048576; BEGIN; INSERT INTO t VALUES(1)")?;
            let error = finish(&mut db, true, result, |_| {
                Err(rusqlite::Error::InvalidQuery)
            })
            .unwrap_err();
            assert!(format!("{error:#}").contains("Removing progress handler"));
            if failed {
                assert_eq!(error.root_cause().to_string(), "original query error");
            }
            check(&db)?;
        }
        Ok(())
    }
}
