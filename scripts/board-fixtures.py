"""Assemble an isolated board-lab import from existing deterministic fixtures."""
import argparse
import shutil
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("samples", type=Path, help="10K tree from scripts/sources.py")
parser.add_argument("large", type=Path, help="scripts/preview-fixtures.py --large output")
parser.add_argument("destination", type=Path, help="unused directory outside the checkout")
args = parser.parse_args()
root = Path(__file__).resolve().parents[1] / "tests"
photos = sorted(args.samples.rglob("*.jpg"))
if len(photos) != 10000:
    parser.error("Expected all 10,000 source photos")
sources = [root / "fixtures" / f"{i}.jpg" for i in range(16)]
sources += [root / "fonts" / name for name in (
    "Roboto.ttf", "RobotoMono.woff", "Serif.otf", "RobotoItalic.woff2"
)]
sources += [args.large / name for name in (
    "Study3840.jpg", "Study7680.jpg", "Study16384.jpg", "Glass.png"
)]
if not all(p.is_file() for p in sources):
    parser.error("Generate the large fixtures and check the local test assets")
args.destination.mkdir()
for p in sources:
    shutil.copyfile(p, args.destination / p.name)
for i, p in enumerate(photos[:1000]):
    shutil.copyfile(p, args.destination / f"sample{i:04}.jpg")
