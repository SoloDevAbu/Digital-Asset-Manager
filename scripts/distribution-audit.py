"""Offline attribution inventory. See docs/distribution-audit.md for scope and source review."""
import argparse
import csv
import hashlib
import html
import io
import json
import os
import re
import subprocess
import tomllib
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
TAURI = Path("src-tauri")
SOURCES = json.loads(Path("scripts/distribution-sources.json").read_text())
TARGETS = {
    "Linux": "x86_64-unknown-linux-gnu",
    "macOS": "aarch64-apple-darwin",
    "Windows": "x86_64-pc-windows-msvc",
}
LICENSE_FILE = re.compile("licen[cs]e|copying|copyright|notice|third.?party", re.I)
rows = []
desktop = defaultdict(set)
connector = defaultdict(set)
mpl = set()


def run(*args):
    return subprocess.check_output(args, text=True).strip()


def legal_files(path):
    return [p for p in path.iterdir()
            if p.is_file() and not p.name.startswith(".") and LICENSE_FILE.search(p.name)
            and p.suffix != ".spdx"]


def clean(body):
    return "\n".join(line.rstrip() for line in body.strip().splitlines())


def notice(text, component, common=False):
    if not text.strip():
        raise ValueError(f"Empty notice for {component}")
    (connector if common else desktop)[clean(text)].add(component)


def file_hash(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def audited_crates():
    # Normal edges, excluding dev/build dependencies and procedural macro implementations.
    reviewed = {url.rsplit("/", 1)[0]: (url, "\n".join(data["text"]))
                for data in SOURCES.values() for url in data.get("sources", [])}
    uses = defaultdict(set)
    sums = {}
    for project in ("src-tauri", "connector"):
        path = Path(project)
        for dep in tomllib.loads((path / "Cargo.lock").read_text())["package"]:
            if "checksum" in dep:
                key = dep["name"], dep["version"]
                if sums.setdefault(key, dep["checksum"]) != dep["checksum"]:
                    raise ValueError(f"Mixed sources for {key}")
        for os_name, target in TARGETS.items():
            features = ["--features", "custom-protocol"] if project == "src-tauri" else []
            tree = run("cargo", "tree", "--locked", "--offline", "--manifest-path",
                       str(path / "Cargo.toml"), "--target", target, "--edges",
                       "normal,no-proc-macro", "--prefix", "none", "--format", "{p}", *features)
            for dep in tree.splitlines():
                name, version = dep.split()[:2]
                if name in {"digital-asset-manager", "dam-connector"}:
                    continue
                uses[name, version[1:]].add(f"{project}/{os_name}")
    registry = Path(os.getenv("CARGO_HOME", Path.home() / ".cargo")) / "registry/src"
    for (name, version), scope in sorted(uses.items()):
        crate = next(registry.glob(f"index.crates.io-*/{name}-{version}"))
        archive = registry.parent / "cache" / crate.parent.name / (crate.name + ".crate")
        if file_hash(archive) != sums[name, version]:
            raise ValueError(f"Cargo archive mismatch for {crate.name}")
        package = tomllib.loads((crate / "Cargo.toml").read_text())["package"]
        terms = package["license"]
        link = f"https://crates.io/api/v1/crates/{name}/{version}/download"
        uses_connector = any(s.startswith("connector/") for s in scope)
        label = f"{name} {version} ({terms})"
        files = legal_files(crate)
        for folder in ("src", "aws-lc"):
            files.extend(p for p in (crate / folder).rglob("LICENSE*") if p.is_file())
        for path in files:
            notice(path.read_text(), f"{label} / {path.relative_to(crate).as_posix()}", uses_connector)
        if terms == "MPL-2.0":
            mpl.add((link, uses_connector))
        elif not files:
            # Some workspaces omit the repository's common license from the crate tarball.
            repo = package["repository"].rstrip("/")
            revision = json.loads((crate / ".cargo_vcs_info.json").read_text())["git"]["sha1"]
            key = f"{repo}/blob/{revision}"
            if key not in reviewed:
                raise ValueError(f"Review license at {key}")
            link, body = reviewed[key]
            notice(body, label, uses_connector)
        rows.append(("crate", name, version, terms, " ".join(sorted(scope)),
                     sums[name, version], link))
        if name == "webview2-com-sys":
            sdk = SOURCES["WebView2LoaderStatic"]
            loader = crate / "x64/WebView2LoaderStatic.lib"
            if file_hash(loader) != sdk["sha256"]:
                raise ValueError("Review new WebView2 loader against Microsoft's SDK")
            notice("\n".join(sdk["text"]), f"Microsoft WebView2 SDK {sdk['version']} / loader")
            rows.append(("native", loader.name, sdk["version"], "BSD-3-Clause and SDK notices",
                         "src-tauri/Windows", sdk["sha256"], sdk["path"]))
        if name == "libsqlite3-sys":
            source = crate / "sqlite3/sqlite3.c"
            with source.open() as f:
                sqlite = next(line.split('"')[1] for line in f if line.startswith("#define SQLITE_VERSION "))
            rows.append(("native", "SQLite amalgamation", sqlite, "Public domain",
                         "desktop", file_hash(source), "https://sqlite.org/copyright.html"))


def rust_runtime():
    # This upstream file includes all standard-library targets. Keep its attributions intact.
    docs = Path(run("rustc", "--print", "sysroot")) / "share/doc/rust"
    version = run("rustc", "--version").split()[1]
    path = docs / "COPYRIGHT-library.html"
    def inline_reference(match):
        body = clean(html.unescape(match[1]))
        ref = "Rust std notice " + hashlib.sha256(body.encode()).hexdigest()[:16]
        notice(body, ref, True)
        return ref

    # Multiple transitive packages have identical terms. Keep references next to each package.
    doc = re.sub("<pre>(.*?)</pre>", inline_reference, path.read_text(), flags=re.S)
    plain = html.unescape(re.sub("<[^>]+>", "", doc))
    notice(re.sub(r"\n\s*\n", "\n\n", plain), f"Rust standard library {version}", True)
    mit = (docs / "licenses/MIT.txt").read_text()
    for label in ("The Rust Project Developers", "The objc2 contributors"):
        notice(mit.replace("<year> <copyright holders>", label), label, label.startswith("The Rust"))
    rows.append(("runtime", "Rust standard library", version, "MIT and listed exceptions",
                 "desktop connector", file_hash(path), f"https://doc.rust-lang.org/{version}/COPYRIGHT-library.html"))


def js_packages():
    packages = {}

    def visit(node):
        for edge in ("dependencies", "optionalDependencies"):
            for key, package in node.get(edge, {}).items():
                # Type declarations and PDF.js's optional server-side native canvas.
                if key.startswith(("@types/", "@napi-rs/canvas")) or key == "csstype":
                    continue
                path = Path(package["path"])
                if path not in packages:
                    packages[path] = "desktop"
                    visit(package)

    visit(json.loads(run("pnpm", "list", "--prod", "--depth", "Infinity", "--json"))[0])
    for helper in ("tailwindcss", "vite"):
        packages[Path("node_modules") / helper] = "generated styles or helpers"
    lock = Path("pnpm-lock.yaml").read_text()
    for path, scope in packages.items():
        package = json.loads((path / "package.json").read_text())
        name, version = package["name"], package["version"]
        npm_key = re.escape(f"{name}@{version}")
        match = re.search(rf"^  '?{npm_key}'?:\n    resolution: {{integrity: ([^}}]+)}}", lock, re.M)
        files = legal_files(path)
        if not files or not match:
            raise ValueError(f"Review lock record and license for {name} {version}")
        for p in files:
            notice(p.read_text(), f"{name} {version} / {p.name}")
        rows.append(("npm", name, version, package["license"], scope, match[1],
                     f"https://www.npmjs.com/package/{name}/v/{version}"))
    data = SOURCES["shadcn"]
    notice("\n".join(data["text"]), "shadcn/ui component patterns")
    rows.append(("source", "shadcn/ui", "patterns", "MIT", "desktop", "", data["path"]))


def resources():
    for name, dirs in [
        ("pdfjs-dist", ["cmaps", "standard_fonts", "wasm", "iccs"]),
        ("tesseract-wasm", ["dist/tesseract-worker.js", "dist/tesseract-core.wasm",
                            "dist/tesseract-core-fallback.wasm"]),
    ]:
        path = Path("node_modules") / name
        version = json.loads((path / "package.json").read_text())["version"]
        for folder in dirs:
            item = path / folder
            for p in item.rglob("*") if item.is_dir() else [item]:
                if not p.is_file() or "quickjs" in p.name:
                    continue
                rel = p.relative_to(path).as_posix()
                if p.name.startswith("LICENSE"):
                    notice(p.read_text(), f"{name} {version} / {rel}")
                terms = "see PREVIEW-NOTICES.txt" if name == "pdfjs-dist" else "see AI-NOTICES.txt"
                rows.append(("resource", rel, version, terms, "desktop", file_hash(p),
                             f"https://www.npmjs.com/package/{name}/v/{version}"))
    for path in [Path("src/icon.png"), *(TAURI / "icons").glob("*")]:
        scope = "desktop extension" if path.name == "128x128.png" else "desktop"
        rows.append(("artwork", path.as_posix(), "", "owner review", scope, file_hash(path), ""))
    pins = (TAURI / "src/ai/packages.rs").read_text()
    matches = re.findall(r'Part\s*\{\s*file:\s*"([^"]+)",\s*url:\s*"([^"]*)",\s*size:\s*(\d+),\s*sha:\s*"([a-f0-9]{64})"', pins)
    terms = SOURCES["model_terms"]
    if {m[3] for m in matches} != set(terms):
        raise ValueError("Review optional package pins")
    for name, url, size, digest in matches:
        rows.append(("model", name, f"{size} bytes", terms[digest], "optional only", digest,
                     url or "local conversion from model.pt"))


def render(texts, shared):
    content = [
        "Generated by scripts/distribution-audit.py. Retain these notices with distributions.",
        "License alternatives are reproduced for reference. Applicable cumulative terms also apply.",
        "Source for unmodified MPL-2.0 components is available from the publishers below.",
        "No terms of this application restrict your rights to those components under the MPL.",
        *(url for url, common in sorted(mpl) if common == shared),
    ]
    for text, labels in sorted(texts.items(), key=lambda item: sorted(item[1])):
        content.extend(("", *sorted(labels), "", text))
    return "\n".join(content) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail if checked-in output differs")
    args = parser.parse_args()
    audited_crates()
    rust_runtime()
    js_packages()
    resources()
    inventory = io.StringIO()
    writer = csv.writer(inventory, lineterminator="\n")
    writer.writerow(("kind", "component", "version_or_size", "declared_terms", "scope",
                     "sha256_or_lock_integrity", "source_or_evidence"))
    writer.writerows(sorted(rows))
    collect = TAURI / "COLLECT-NOTICES.txt"
    marker = "\n=== Current connector and shared runtime notices ===\n"
    legacy = collect.read_text().split(marker)[0].rstrip() + "\n"
    # Reference identical texts already in shipped files, keeping all component associations.
    common = render(connector, True)
    sources = {collect.name: clean(legacy + common)}
    for component in ("AI", "IMPORT", "PREVIEW"):
        file = TAURI / f"{component}-NOTICES.txt"
        sources[file.name] = clean(file.read_text())
    for text in list(desktop):
        for name, contents in sources.items():
            if len(text) > 750 and text in contents:
                desktop[f"See {name} for these terms."].update(desktop.pop(text))
                break
    results = {
        Path("docs/distribution-inventory.csv"): inventory.getvalue(),
        TAURI / "RUNTIME-NOTICES.txt": render(desktop, False),
        collect: legacy + marker + common,
    }
    bundled = json.loads((TAURI / "tauri.conf.json").read_text())["bundle"]["resources"]
    required = {*sources.keys(), "RUNTIME-NOTICES.txt"}
    if missing := required.difference(bundled):
        raise ValueError(f"Missing Tauri bundle resources: {sorted(missing)}")
    for path, content in results.items():
        if args.check:
            if not path.exists() or path.read_text() != content:
                raise SystemExit(f"Stale {path}")
        else:
            path.write_text(content, newline="\n")
        print(path, len(content.encode()), "bytes")


if __name__ == "__main__":
    main()
