// Shared on-disk protocol. No client-controlled path, command or destination name.
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const LIMIT: u64 = 24 << 20;
pub const VERSION: u8 = 1;
#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Capture {
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub source: String,
    pub direct: String,
    pub title: String,
    pub description: String,
    pub tags: String,
    pub folder: Option<i64>,
    pub collection: Option<i64>,
}
impl Capture {
    pub fn extension(&self) -> Result<&'static str> {
        ensure!(
            (1..=LIMIT).contains(&self.size)
                && self.name.len() <= 200
                && self.title.len() <= 512
                && self.source.len() <= 2048
                && self.direct.len() <= 2048
                && self.description.len() <= 4096
                && self.tags.len() <= 2048,
            "Invalid capture"
        );
        Ok(match self.mime.as_str() {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            "image/gif" => "gif",
            _ => anyhow::bail!("Unsupported image"),
        })
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub v: u8,
    pub session: String,
    pub capture: Option<Capture>,
}
pub fn base() -> Result<PathBuf> {
    let root = dirs::home_dir().context("No home")?.join(".dam-bridge-v1");
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        if !root.try_exists()? {
            fs::DirBuilder::new().mode(0o700).create(&root)?;
        }
        ensure!(
            root.metadata()?.permissions().mode() & 0o077 == 0,
            "Private directory required"
        );
    }
    #[cfg(not(unix))]
    fs::create_dir_all(&root)?;
    ensure!(
        root.is_dir() && !root.is_symlink(),
        "Invalid bridge directory"
    );
    Ok(root)
}
pub fn valid(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|c| c.is_ascii_hexdigit())
}
pub fn publish(path: &Path, message: &impl Serialize) -> Result<()> {
    let temp = tempfile::NamedTempFile::new_in(path.parent().context("Missing parent")?)?;
    serde_json::to_writer(temp.as_file(), message)?;
    temp.persist(path)?;
    Ok(())
}
