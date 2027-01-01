use super::*;

struct Builder<'a> {
    source: &'a Path,
    stage: &'a Path,
    base: Option<PathBuf>,
    files: BufWriter<fs::File>,
    meter: Meter<'a>,
    shared: u64,
    bytes: u64,
    count: u64,
    buffer: Vec<u8>,
}

impl Builder<'_> {
    fn record(&mut self, path: String, bytes: u64, digest: String) -> Result<()> {
        let line = serde_json::to_vec(&Item {
            path,
            bytes,
            digest,
        })?;
        ensure!(line.len() < 16384, "Backup filename too long");
        self.files.write_all(&line)?;
        self.files.write_all(b"\n")?;
        self.bytes = self.bytes.checked_add(bytes).context("Backup too large")?;
        self.count += 1;
        Ok(())
    }

    fn original(&mut self, key: String, ext: String, path: String, bytes: u64) -> Result<()> {
        check(self.meter.cancel)?;
        ensure!(
            storage::relative(&key, &ext)? == path,
            "Unsafe managed path"
        );
        let src = storage::target(self.source, &key, &ext, false)?;
        let meta = file(&src).context("Managed original unavailable. Run Library Health.")?;
        ensure!(
            meta.len() == bytes,
            "Original size changed. Run Library Health."
        );
        let dest = storage::target(&self.stage.join("data"), &key, &ext, true)?;
        // Only link two backup entries. The live library and restored
        // libraries always own independent bytes.
        if let Some(base) = &self.base {
            let prior = storage::target(base, &key, &ext, false)?;
            if prior.try_exists()? {
                let previous = file(&prior)?;
                if previous.len() == bytes
                    && previous
                        .modified()
                        .ok()
                        .is_some_and(|m| Some(m) == meta.modified().ok())
                    && fs::hard_link(&prior, &dest).is_ok()
                {
                    let cancel = self.meter.cancel;
                    let hash = digest(&dest, cancel, |n| self.meter.tick(n))?;
                    ensure!(
                        hash == key,
                        "Previous original is damaged. Create a full backup to start a fresh copy."
                    );
                    self.meter.advance(0)?;
                    self.shared += bytes;
                    return self.record(path, bytes, hash);
                }
            }
        }
        let hash = transfer(&src, &dest, bytes, &mut self.buffer, &mut self.meter)?;
        ensure!(
            hash == key,
            "Original checksum changed. Run Library Health."
        );
        self.record(path, bytes, hash)
    }

    fn auxiliary(&mut self, path: String) -> Result<()> {
        safe_path(&path)?;
        let src = if path == SOURCE {
            self.source.join("library.json")
        } else {
            self.source.join(&path)
        };
        let dest = if path == SOURCE {
            self.stage.join(SOURCE)
        } else {
            self.stage.join("data").join(&path)
        };
        let bytes = file(&src)?.len();
        self.meter.total = self
            .meter
            .total
            .checked_add(bytes)
            .context("Backup too large")?;
        let digest = transfer(&src, &dest, bytes, &mut self.buffer, &mut self.meter)?;
        self.record(path, bytes, digest)
    }

    fn folder(&mut self, dir: &str) -> Result<()> {
        let base = self.source.join(dir);
        storage::folder(&base)?;
        for entry in walkdir::WalkDir::new(base)
            .follow_root_links(false)
            .max_open(33)
        {
            check(self.meter.cancel)?;
            let entry = entry?;
            ensure!(
                entry.depth() <= 32 && !storage::linked(entry.path()),
                "Unsafe supporting file"
            );
            if entry.depth() == 0 {
                continue;
            }
            let name = entry
                .file_name()
                .to_str()
                .context("Non-Unicode library entry")?;
            library::portable(name)?;
            let path = entry
                .path()
                .strip_prefix(self.source)?
                .to_str()
                .context("Invalid path")?
                .replace('\\', "/");
            if entry.file_type().is_dir() {
                fs::create_dir(self.stage.join("data").join(&path))?;
            } else if !name.ends_with(".part") && !name.ends_with(".tmp") && name != ".DS_Store" {
                self.auxiliary(path)?;
            }
        }
        Ok(())
    }
}

impl Vault {
    pub fn create_point(
        &self,
        root: &Path,
        name: &str,
        incremental: bool,
        caches: bool,
        cancel: &Arc<AtomicBool>,
        progress: &dyn Fn(u64, u64),
    ) -> Result<Point> {
        check(cancel)?;
        ensure!(
            registry::identity(root)?.as_ref() == Some(&self.source),
            "Wrong library for this backup destination"
        );
        let source = checked_dir(root)?;
        ensure!(
            !self.root.starts_with(&source) && !source.starts_with(&self.root),
            "Nested backups are unsafe"
        );
        outside(self.root.parent().context("Missing parent")?)?;
        let history = self.list()?;
        let serial = history
            .first()
            .map_or(0, |p| p.serial)
            .checked_add(1)
            .context("Invalid recovery sequence")?;
        let previous = if incremental {
            history
                .into_iter()
                .find(|p| matches!(p.status.as_str(), "verified" | "partial"))
                .map(|p| self.path(&p.id).map(|dir| dir.join("data")))
                .transpose()?
        } else {
            None
        };
        if let Some(data) = &previous {
            storage::folder(data)?;
        }
        let id = registry::new_id()?;
        let stage = tempfile::Builder::new()
            .prefix(".creating-")
            .tempdir_in(&self.root)?;
        let dir = stage.path();
        let data = dir.join("data");
        fs::create_dir(&data)?;
        storage::folder(&source.join("database"))?;
        file(&source.join(DB))?;
        for suffix in ["-wal", "-shm", "-journal"] {
            ensure!(
                !storage::linked(&source.join(format!("{DB}{suffix}"))),
                "Unsafe database journal"
            );
        }
        let mut meter = Meter::new(cancel, progress);
        // The live task lease prevents imports and purges. A second
        // connection pins the snapshot without holding the catalog mutex.
        let created = now()?;
        snapshot(&library::writer(&source)?, &data, &mut meter)?;
        for folder in library::DIRS {
            if folder != "database" {
                fs::create_dir(data.join(folder))?;
            }
        }
        let db_path = data.join(DB);
        let copy = Connection::open(&db_path)?;
        copy.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA cache_size=-4096;")?;
        ensure!(
            !copy.query_row("SELECT EXISTS(SELECT 1 FROM pending)", [], |row| row
                .get::<_, bool>(0))?,
            "Finish pending recovery before backup"
        );
        let count = copy.query_row("SELECT count(*) FROM assets", [], |r| r.get::<_, u64>(0))?;
        let originals = copy.query_row(
            "SELECT coalesce(sum(bytes),0) FROM assets JOIN managed ON asset=id",
            [],
            |r| r.get::<_, u64>(0),
        )?;
        if previous.is_none() {
            preflight(originals, fs2::available_space(dir)?)?;
        }
        meter.total = meter
            .done
            .checked_add(originals)
            .and_then(|n| n.checked_add(1))
            .context("Library too large")?;
        let inventory = dir.join(INVENTORY);
        let mut build = Builder {
            source: &source,
            stage: dir,
            base: previous,
            files: BufWriter::new(fs::File::create_new(&inventory)?),
            meter,
            shared: 0,
            count: 0,
            bytes: 0,
            buffer: vec![0; 65536],
        };
        build.auxiliary(SOURCE.into())?;
        build.folder("metadata")?;
        // Legacy JPEG previews can be the only visual representation.
        build.folder("previews")?;
        cancellable(&copy, cancel, || {
            if caches {
                let mut thumbs = copy.prepare("SELECT preview,edge FROM thumbnails")?;
                let mut rows = thumbs.query([])?;
                storage::folder(&source.join("thumbnails"))?;
                while let Some(row) = rows.next()? {
                    check(cancel)?;
                    let path = crate::thumbnails::cache_file(&source, row.get(0)?, row.get(1)?);
                    // Eviction during a live snapshot can remove a regenerable
                    // entry. A later cache miss rebuilds it.
                    if path.try_exists()? {
                        build.auxiliary(
                            path.strip_prefix(&source)?
                                .to_str()
                                .context("Invalid thumbnail")?
                                .replace('\\', "/"),
                        )?;
                    }
                }
            } else {
                copy.execute("DELETE FROM thumbnails", [])?;
            }
            let mut stmt =
                copy.prepare("SELECT digest,ext,path,bytes FROM managed JOIN assets ON asset=id")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                build.original(row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)?;
            }
            Ok(())
        })?;
        drop(copy);
        fs::File::options().write(true).open(&db_path)?.sync_all()?;
        build.record(
            DB.into(),
            file(&db_path)?.len(),
            digest(&db_path, cancel, |_| {})?,
        )?;
        build.files.flush()?;
        build.files.get_ref().sync_all()?;
        drop(build.files);
        let point = Point {
            id: id.clone(),
            library: name.into(),
            source: self.source.clone(),
            mode: if incremental { "incremental" } else { "full" }.into(),
            created,
            serial,
            count,
            bytes: build.bytes,
            added: build.bytes - build.shared,
            caches,
            pinned: false,
            status: "verified".into(),
        };
        let header = Header {
            version: 1,
            schema: 12,
            app: env!("CARGO_PKG_VERSION").into(),
            inventory: digest(&inventory, cancel, |_| {})?,
            files: build.count,
            point,
        };
        let bytes = serde_json::to_vec(&header)?;
        registry::publish(dir, RECORD, &bytes)?;
        registry::publish(dir, "seal", sha(&bytes).as_bytes())?;
        // transfer() reread each newly written file. Reused objects were
        // hashed once above. Now verify the sealed inventory and catalog.
        self.inspect(
            dir,
            &self.header(dir, &id)?,
            false,
            None,
            cancel,
            &|_, _| {},
        )?;
        registry::publish(dir, "check", b"verified")?;
        for entry in walkdir::WalkDir::new(dir).contents_first(true).max_open(36) {
            check(cancel)?;
            let entry = entry?;
            if entry.file_type().is_dir() {
                sync_dir(entry.path())?;
            }
        }
        ensure!(
            registry::identity(&source)?.as_ref() == Some(&self.source),
            "Source disconnected"
        );
        check(cancel)?;
        publish(dir, &self.root.join(&id))
            .context("Could not publish the verified recovery point")?;
        let _ = stage.keep();
        sync_dir(&self.root)?;
        progress(header.point.bytes, header.point.bytes);
        Ok(header.point)
    }
}
