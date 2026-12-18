//! Generate mixed-aspect, test-only JPEG sources for native import screenshots.
use anyhow::{ensure, Context, Result};
use std::{fs, path::Path};
fn main() -> Result<()> {
    let arg = std::env::args()
        .nth(1)
        .context("Provide a fresh directory")?;
    let dest = Path::new(&arg);
    ensure!(!dest.exists(), "Choose a new source directory");
    fs::create_dir(dest)?;
    for (i, name) in [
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
    ]
    .iter()
    .enumerate()
    {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("../tests/fixtures/{i}.jpg"));
        let img = image::open(src)?;
        for (j, suffix) in ["", " Detail", " Study"].iter().enumerate() {
            let (w, h) = [
                (306, 306),
                (232, 306),
                (306, 214),
                (306, 258),
                (214, 306),
                (306, 190),
                (266, 306),
            ][(i + j * 2) % 7];
            img.crop_imm((306 - w) / 2, (306 - h) / 2, w, h)
                .save(dest.join(format!("{name}{suffix}.jpg")))?;
        }
    }
    Ok(())
}
