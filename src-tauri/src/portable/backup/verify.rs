use super::*;

pub(super) fn safe_path(path: &str) -> Result<()> {
    if path == DB || path == SOURCE {
        return Ok(());
    }
    ensure!(
        matches!(
            path.split_once('/'),
            Some(("originals" | "metadata" | "previews" | "thumbnails", _))
        ),
        "Unexpected backup path"
    );
    for (n, part) in path.split('/').enumerate() {
        ensure!(n <= 32, "Path too deep");
        library::portable(part)?;
    }
    Ok(())
}

fn resolve(root: &Path, path: &str, create: bool) -> Result<PathBuf> {
    safe_path(path)?;
    storage::folder(root)?;
    let mut out = root.to_owned();
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        out.push(part);
        if parts.peek().is_some() {
            if create && !out.try_exists()? {
                fs::create_dir(&out)?;
            }
            storage::folder(&out)?;
        }
    }
    Ok(out)
}

fn archive_db(data: &Path) -> Result<Connection> {
    let path = resolve(data, DB, false)?;
    file(&path)?;
    for suffix in ["-wal", "-journal", "-shm"] {
        let sidecar = data.join(format!("{DB}{suffix}"));
        ensure!(
            !storage::linked(&sidecar) && !sidecar.try_exists()?,
            "Unexpected backup journal"
        );
    }
    let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA cache_size=-4096; PRAGMA temp_store=FILE; PRAGMA temp.cache_size=-2048;")?;
    ensure!(
        db.query_row("PRAGMA application_id", [], |r| r.get::<_, i64>(0))? == 1145130289
            && db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? == 12,
        "Unsupported backup catalog"
    );
    Ok(db)
}

impl Vault {
    pub(super) fn inspect(
        &self,
        dir: &Path,
        h: &Header,
        full: bool,
        restore: Option<&Path>,
        cancel: &Arc<AtomicBool>,
        progress: &dyn Fn(u64, u64),
    ) -> Result<()> {
        let data = dir.join("data");
        let inventory = dir.join(INVENTORY);
        let mut meter = Meter::new(cancel, progress);
        meter.total = h.point.bytes;
        progress(0, meter.total);
        check(cancel)?;
        file(&inventory)?;
        let mut input = BufReader::new(fs::File::open(&inventory)?);
        let mut buffer = vec![0u8; 65536];
        let mut line = Vec::new();
        let mut sha = Sha256::new();
        let mut db = archive_db(&data)?;
        cancellable(&mut db, cancel, |db| {
            db.execute_batch("CREATE TEMP TABLE proofs(key TEXT PRIMARY KEY,path TEXT,digest TEXT,bytes INTEGER) WITHOUT ROWID;")?;
            let tx = db.unchecked_transaction()?;
            let mut add = tx.prepare("INSERT INTO temp.proofs VALUES (?,?,?,?)")?;
            let mut entries = 0;
            let mut saw_source = false;
            let mut saw_db = false;
            loop {
                check(cancel)?;
                line.clear();
                if input.by_ref().take(16385).read_until(b'\n', &mut line)? == 0 {
                    break;
                }
                ensure!(
                    line.len() <= 16384 && line.ends_with(b"\n"),
                    "Invalid inventory record"
                );
                sha.update(&line);
                let item: Item = serde_json::from_slice(&line)?;
                entries += 1;
                ensure!(
                    entries <= h.files
                        && item.digest.len() == 64
                        && item.digest.bytes().all(|b| b.is_ascii_hexdigit()),
                    "Invalid backup inventory"
                );
                let src = if item.path == SOURCE {
                    saw_source = true;
                    let src = dir.join(SOURCE);
                    ensure!(
                        registry::backup_identity(&registry::read(&src, 4095)?)? == self.source,
                        "Incorrect library identity"
                    );
                    src
                } else {
                    resolve(&data, &item.path, false)?
                };
                if item.path == DB {
                    saw_db = true;
                }
                ensure!(
                    file(&src)?.len() == item.bytes
                        && item.bytes <= meter.total.saturating_sub(meter.done),
                    "Missing or truncated backup file"
                );
                let hash = if let Some(stage) = restore {
                    let dest = if item.path == SOURCE {
                        stage.join("library.json")
                    } else {
                        resolve(stage, &item.path, true)?
                    };
                    transfer(&src, &dest, item.bytes, &mut buffer, &mut meter)?
                } else if full || item.path == SOURCE || item.path == DB {
                    digest(&src, cancel, |n| meter.tick(n))?
                } else {
                    meter.advance(item.bytes)?;
                    item.digest.clone()
                };
                ensure!(
                    hash == item.digest,
                    "Backup checksum mismatch. Try a different recovery point."
                );
                add.execute(rusqlite::params![
                    item.path.to_lowercase(),
                    item.path,
                    hash,
                    item.bytes
                ])
                .context("Duplicate or conflicting inventory entry")?;
            }
            ensure!(
                saw_source
                    && saw_db
                    && entries == h.files
                    && meter.done == h.point.bytes
                    && storage::hex(sha) == h.inventory,
                "Incomplete or damaged backup inventory"
            );
            integrity(&tx)?;
            ensure!(
                tx.query_row("SELECT count(*) FROM assets", [], |r| r.get::<_, u64>(0))?
                    == h.point.count,
                "Asset count mismatch"
            );
            check_proofs(&tx, cancel)?;
            ensure!(tx.query_row("SELECT (SELECT count(*) FROM temp.proofs WHERE key GLOB 'originals/*')=(SELECT count(*) FROM managed)",[],|r|r.get::<_,bool>(0))?,"Unexpected original files");
            Ok(())
        })
    }

    pub fn verify(
        &self,
        id: &str,
        full: bool,
        cancel: &Arc<AtomicBool>,
        progress: &dyn Fn(u64, u64),
    ) -> Result<()> {
        self.connected()?;
        let dir = self.path(id)?;
        let key = registry::file_id(&dir)?;
        let h = self.header(&dir, id)?;
        ensure!(
            full || h.point.status != "damaged",
            "Run Verify all to recheck a damaged backup"
        );
        let result = self.inspect(&dir, &h, full, None, cancel, progress);
        check(cancel)?;
        self.connected()?;
        self.unchanged(id, &key)?;
        let status = if result.is_err() {
            "damaged"
        } else if full {
            "verified"
        } else {
            "partial"
        };
        // Reading a surviving read-only backup must remain possible.
        let _ = registry::publish(&dir, "check", status.as_bytes());
        result
    }

    pub fn restore(
        &self,
        id: &str,
        parent: &Path,
        name: &str,
        cancel: &Arc<AtomicBool>,
        progress: &dyn Fn(u64, u64),
    ) -> Result<PathBuf> {
        check(cancel)?;
        self.connected()?;
        let dir = self.path(id)?;
        let key = registry::file_id(&dir)?;
        let h = self.header(&dir, id)?;
        library::valid_name(name)?;
        library::portable(name)?;
        let parent = checked_dir(parent)?;
        outside(&parent)?;
        let target = parent.join(name);
        ensure!(
            !target.try_exists()? && !storage::linked(&target),
            "Choose a new folder name"
        );
        preflight(h.point.bytes, fs2::available_space(&parent)?)?;
        let stage = Stage::new(&parent, ".dam-copy-")?;
        for sub in library::DIRS {
            fs::create_dir(stage.path().join(sub))?;
        }
        self.inspect(&dir, &h, true, Some(stage.path()), cancel, progress)?;
        registry::write_identity(stage.path(), &registry::new_id()?)?;
        {
            let mut lib = library::open(stage.path())?;
            cancellable(&mut lib.db, cancel, integrity)?;
        }
        stage.sync(cancel)?;
        self.connected()?;
        self.unchanged(id, &key)?;
        stage
            .publish(&target)
            .context("Could not confirm publication. Check the destination before retrying")?;
        Ok(target)
    }
}
