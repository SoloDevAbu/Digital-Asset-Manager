"""Opt-in local CPU profile. Requires psutil, Pillow and the licensed fixtures in docs/local-ai.md."""
import json
import os
from pathlib import Path
import statistics
import struct
import subprocess
import sys
import threading
import time

import psutil
from PIL import Image, ImageOps

root = Path(os.environ["DAM_AI_FIXTURE"]).resolve()
binary = Path(sys.argv[1]).resolve(strict=True)
cases = [
    ("astronaut.png", "astronaut in a spacesuit"),
    ("coffee.png", "a cup of coffee"),
    ("chelsea.png", "a cat"),
    ("rocket.jpg", "a rocket on a launch pad"),
    ("horse.png", "a horse"),
    ("camera.png", "a man with a camera"),
]
# This profile excludes decoding. The Rust real_clip test covers the actual preprocessor.
images = []
for name, _ in cases:
    with Image.open(root / "fixtures" / name) as image:
        images.append(ImageOps.fit(image.convert("RGB"), (224, 224)).tobytes())


def measure(child, start, threads):
    process = psutil.Process(child.pid)
    samples = []

    def sample():
        while child.poll() is None:
            try:
                info = process.memory_full_info()
                samples.append((info.rss, getattr(info, "pss", 0)))
            except psutil.Error:
                return
            time.sleep(0.1)

    def call(data):
        child.stdin.write(struct.pack("<I", len(data)) + data)
        child.stdin.flush()
        vector = struct.unpack("<512f", child.stdout.read(2048))
        assert abs(sum(x*x for x in vector) - 1) < 0.0005
        return vector

    def cpu():
        return sum(process.cpu_times()[:2])

    monitor = threading.Thread(target=sample, daemon=True)
    monitor.start()
    call(b"test")
    load = time.monotonic() - start
    start = time.monotonic()
    labels = [call(("a picture of " + label).encode()) for _, label in cases]
    latency = (time.monotonic() - start) / len(labels)
    before = cpu()
    start = time.monotonic()
    vectors, times = [], []
    for image in images * 3:
        t = time.monotonic()
        vectors.append(call(image))
        times.append(time.monotonic() - t)
    elapsed = time.monotonic() - start
    usage = 100 * (cpu() - before) / elapsed
    correct = 0
    for index, vector in enumerate(vectors[:len(labels)]):
        scores = [sum(x*y for x, y in zip(vector, label)) for label in labels]
        correct += scores.index(max(scores)) == index
    before = cpu()
    time.sleep(2)
    idle = (cpu() - before) * 50
    # Sample before closing stdin. The monitor can observe partial process
    # teardown after EOF and would undercount resident idle weights.
    settled = process.memory_info().rss
    child.stdin.close()
    assert child.wait(timeout=8) == 0
    monitor.join()
    assert not psutil.pid_exists(child.pid)
    print(json.dumps(dict(
        threads=threads, loadAndFirstTextSeconds=load, meanPromptSeconds=latency,
        installedBytes=sum((root / name).stat().st_size for name in (
            "vocab.gz", "model.int8" if (root / "model.int8").exists() else "model.pt")),
        settledRssMiB=settled/1048576,
        peakRssMiB=max(x for x, _ in samples) / 1048576,
        peakPssMiB=max(y for _, y in samples) / 1048576 or None,
        cpuPercent=usage, imagesPerSecond=len(times)/elapsed,
        medianMs=1000*statistics.median(times), worstMs=1000*max(times),
        correct=correct, total=len(labels), idleCpuPercent=idle,
    )), flush=True)


for count in (1, 2):
    env = dict(os.environ, RAYON_NUM_THREADS=str(count),
               CANDLE_NUM_THREADS=str(count), DAM_ENCODER_ROOT=str(root))
    begin = time.monotonic()
    with subprocess.Popen([binary, "--dam-encoder"], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, env=env) as encoder:
        try:
            measure(encoder, begin, count)
        finally:
            if encoder.poll() is None:
                encoder.kill()
