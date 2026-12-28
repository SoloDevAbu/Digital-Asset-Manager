use anyhow::{ensure, Context, Result};
use serde_json::json;
use std::{env, fs, path::PathBuf};
const HOST: &str = "com.solodevabu.dam";
const CHROME: &str = "chrome-extension://ddooojiaemlilfgofbafijnkdbglcmaa/";
const GECKO: &str = "collect@solodevabu.local";
pub fn authorized(args: &[String]) -> bool {
    matches!(args.first(),Some(s) if s==CHROME)
        || (args.get(1).map(String::as_str) == Some(GECKO)
            && args[0].ends_with("com.solodevabu.dam.json"))
}
fn directory(browser: &str) -> Result<PathBuf> {
    let home = dirs::home_dir().context("Home unavailable")?;
    let index = match browser {
        "chrome" => 0,
        "edge" => 1,
        "firefox" => 2,
        "chromium" => 3,
        _ => anyhow::bail!("Choose chrome, edge, chromium or firefox"),
    };
    #[cfg(target_os = "linux")]
    let dir = if index == 2 {
        home.join(".mozilla/native-messaging-hosts")
    } else {
        dirs::config_dir()
            .context("Config unavailable")?
            .join(["google-chrome", "microsoft-edge", "", "chromium"][index])
            .join("NativeMessagingHosts")
    };
    #[cfg(target_os = "macos")]
    let dir = home
        .join("Library/Application Support")
        .join(["Google/Chrome", "Microsoft Edge", "Mozilla", "Chromium"][index])
        .join("NativeMessagingHosts");
    #[cfg(windows)]
    let dir = home.join("AppData/Local/DAM/Hosts").join(index.to_string());
    Ok(dir)
}
pub fn run(op: &str, browser: &str) -> Result<()> {
    let dir = directory(browser)?;
    let file = dir.join(format!("{HOST}.json"));
    let mut m = json!({"name":HOST,"description":"Digital Asset Manager local capture","type":"stdio","path":env::current_exe()?});
    if browser == "firefox" {
        m["allowed_extensions"] = json!([GECKO]);
    } else {
        m["allowed_origins"] = json!([CHROME]);
    }
    if file.try_exists()? {
        ensure!(
            !file.is_symlink() && file.metadata()?.len() < 16384,
            "Invalid manifest"
        );
        let prior: serde_json::Value = serde_json::from_slice(&fs::read(&file)?)?;
        ensure!(
            prior["name"] == HOST && (op != "install" || prior == m),
            "Existing registration. Review and use repair."
        );
    }
    if op != "remove" {
        fs::create_dir_all(&dir)?;
        crate::wire::publish(&file, &m)?;
    }
    #[cfg(windows)]
    {
        let key = format!(
            "HKCU\\Software\\{}\\NativeMessagingHosts\\{HOST}",
            match browser {
                "chrome" => "Google\\Chrome",
                "edge" => "Microsoft\\Edge",
                "firefox" => "Mozilla",
                _ => "Chromium",
            }
        );
        let mut command = std::process::Command::new(
            PathBuf::from(env::var_os("SystemRoot").context("Windows unavailable")?)
                .join("System32/reg.exe"),
        );
        if op == "remove" {
            command.args(["delete", &key, "/ve", "/f"]);
        } else {
            command
                .args(["add", &key, "/ve", "/t", "REG_SZ", "/d"])
                .arg(&file)
                .arg("/f");
        }
        ensure!(command.status()?.success(), "Registry update failed");
    }
    if op == "remove" && file.try_exists()? {
        fs::remove_file(file)?;
    }
    Ok(())
}
