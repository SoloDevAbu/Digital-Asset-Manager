"""Sample the backup benchmark's Rust process while forwarding a serial release test run.

python scripts/measure-backup.py cargo test --release --locked --manifest-path \
    src-tauri/Cargo.toml --bin digital-asset-manager -- --ignored --test-threads=1 --nocapture
"""
import re
import subprocess
import sys
import threading
import time

import psutil


def sample(pid, stop, measurements):
    process = psutil.Process(pid)
    while True:
        try:
            times = process.cpu_times()
            memory = process.memory_info()
            measurements.append((time.monotonic(), times.user + times.system, memory.rss))
        except psutil.NoSuchProcess:
            return
        if stop.is_set():
            return
        stop.wait(0.05)


def run(command):
    marks = re.compile(r"BACKUP_PROFILE (start|end) (\d+) (\d+) (full|incremental|restore)")
    active = None
    completed = set()
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) as child:
        for line in child.stdout:
            print(line, end="", flush=True)
            match = marks.search(line)
            if not match:
                continue
            edge, pid, rows, action = match.groups()
            if edge == "start":
                if active:
                    raise RuntimeError("Run tests with --test-threads=1")
                active = (pid, rows, action)
                measurements = []
                stop = threading.Event()
                meter = threading.Thread(target=sample, args=(int(pid), stop, measurements), daemon=True)
                meter.start()
            else:
                if active != (pid, rows, action):
                    raise RuntimeError("Unexpected profiling marker")
                stop.set()
                meter.join()
                active = None
                if len(measurements) < 2:
                    raise RuntimeError("Insufficient process samples")
                elapsed = measurements[-1][0] - measurements[0][0]
                cpu = (measurements[-1][1] - measurements[0][1]) * 100 / elapsed
                peak = max(row[2] for row in measurements) / 1048576
                print(f"backup {action} assets={rows} cpu_percent={cpu:.2f} peak_rss_MiB={peak:.2f}")
                completed.add((rows, action))
    if child.returncode:
        return child.returncode
    if active or len(completed) != 6:
        raise RuntimeError("Expected all six backup stages with --ignored --nocapture")
    return 0


if __name__ == "__main__":
    if len(sys.argv) == 1:
        sys.exit(__doc__)
    sys.exit(run(sys.argv[1:]))
