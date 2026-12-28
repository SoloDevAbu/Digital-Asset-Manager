"""On Linux, run the real stdio connector and release WebView concurrently.

Run from the probe directory used by scripts/measure.py. Supply a fresh
100K fixture and the release connector. Requires Pillow and psutil.
"""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
import traceback
from PIL import Image, ImageDraw

catalog = Path(sys.argv[1]).resolve()
connector = Path(sys.argv[2]).resolve(strict=True)
assert (catalog / ".dam-fixture").is_file()
origin = "chrome-extension://ddooojiaemlilfgofbafijnkdbglcmaa/"


def sample(n):
    image = Image.new("RGB", (480, 320), (n % 256, 72, n // 4))
    draw = ImageDraw.Draw(image)
    draw.ellipse((n % 165, 30, 420, 310), fill=(241, n % 255, 96))
    draw.text((15, 10), str(n), fill="white")
    stream = io.BytesIO()
    image.save(stream, format="PNG")
    return stream.getvalue()


def exchange(process, op, **args):
    data = json.dumps(dict(v=1, op=op, **args)).encode()
    process.stdin.write(struct.pack("=I", len(data)) + data)
    process.stdin.flush()
    size, = struct.unpack("=I", process.stdout.read(4))
    assert 0 < size <= 320 << 10
    result = json.loads(process.stdout.read(size))
    assert result["ok"] and result["v"] == 1, result
    return result


with tempfile.TemporaryDirectory() as home:
    env = dict(os.environ, HOME=home, XDG_CONFIG_HOME=home + "/.config",
               XDG_DATA_HOME=home + "/.local/share", DAM_NATIVE_TIMEOUT="360",
               DAM_PREVIEW_CHECK="collect-soak")
    monitor = subprocess.Popen([sys.executable, Path(__file__).with_name("measure.py"), catalog], env=env)
    start = time.monotonic()
    try:
        while not (Path(home) / ".dam-bridge-v1/active").exists():
            assert monitor.poll() is None and time.monotonic() - start < 60, "No desktop bridge"
            time.sleep(.05)
        expected = set()
        with subprocess.Popen([connector, origin], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, env=env) as host:
            token = exchange(host, "hello")["session"]
            begin = time.monotonic()
            for n in range(1000):
                raw = sample(n)
                expected.add(hashlib.sha256(raw).hexdigest())
                capture = dict(name=f"Reference {n}", size=len(raw), mime="image/png",
                               source="https://example.test/", title="Studio",
                               direct="", description="", tags="Collect",
                               folder=None, collection=None)
                exchange(host, "begin", session=token, capture=capture)
                exchange(host, "chunk", data=base64.b64encode(raw).decode())
                assert not exchange(host, "finish")["duplicate"]
                # Keep transfers running during both grid and canvas gestures.
                time.sleep(.03)
            print("1000 connector transfers in seconds", time.monotonic() - begin, flush=True)
        assert monitor.wait(timeout=120) == 0
        db = sqlite3.connect((catalog / "database/catalog.sqlite").as_uri() + "?mode=ro", uri=True)
        assert len(expected) == 1000
        assert expected <= {row[0] for row in db.execute("SELECT digest FROM managed")}
        assert not db.execute("PRAGMA foreign_key_check").fetchone()
        print("Verified all 1000 digests and foreign keys")
    except Exception:
        traceback.print_exc()
        raise
    finally:
        if monitor.poll() is None:
            monitor.wait(timeout=375)
