"""Create a fresh, nested tree of distinct JPEGs for development-only imports."""
from pathlib import Path
import sys

root=Path(sys.argv[1])
root.mkdir()
samples=[p.read_bytes() for p in sorted(Path("tests/fixtures").glob("*.jpg"))]
names=["Solstice", "Tide", "Bloom", "Facade", "Studio", "Horizon", "Canyon", "Shadow",
       "Form", "Ridge", "Amber", "Spiral", "Mist", "Chrome", "Dune", "Linen"]
for i in range(int(sys.argv[2])):
    dest=root / f"Collection {i//250}" / f"Day {i//50}"
    dest.mkdir(parents=True, exist_ok=True)
    src=samples[i%len(samples)]
    # A legal JPEG comment makes each source unique without changing pixel data.
    comment=f"Sample {i:06}".encode()
    marker=b"\xff\xfe"+(len(comment)+2).to_bytes(2,"big")+comment
    (dest/f"{names[i%len(names)]} {i:05}.jpg").write_bytes(src[:2]+marker+src[2:])
