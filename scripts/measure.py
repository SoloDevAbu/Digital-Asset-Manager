"""Measure a generated catalog on Linux with psutil. See docs/performance.md."""
import os
from pathlib import Path
import statistics
import subprocess
import sys
import threading
import time

import psutil

root = Path(sys.argv[1]).resolve()
if not (root / ".dam-fixture").is_file():
    sys.exit("Pass the path to a generated development library")
start = time.monotonic()
app = subprocess.Popen(
    [os.environ["DAM_NATIVE_RUNNER"], "src-tauri/target/release/digital-asset-manager"],
    env=dict(os.environ, DAM_TEST_LIBRARY=str(root)),
    stdout=subprocess.PIPE,
    text=True,
)
samples = []
families = {}
resources = {}
trace_resources = os.environ.get("DAM_RESOURCE_TRACE") == "1"
stage = "startup"
passed = False


def monitor():
    # Sum RSS and proportional memory. Retain CPU deltas for exited processes.
    previous = {}
    consumed = 0
    while app.poll() is None:
        try:
            parent = psutil.Process(app.pid)
            rss = pss = 0
            io = reads = 0
            descriptors = threads = processes = 0
            breakdown = {}
            for proc in [parent] + parent.children(recursive=True):
                if proc.name().startswith(("digital-asset", "WebKit", "gst-plugin", "gst-ptp")):
                    if trace_resources:
                        descriptors += proc.num_fds()
                        threads += proc.num_threads()
                        processes += 1
                    info = proc.memory_full_info()
                    rss += info.rss
                    pss += info.pss
                    disk = proc.io_counters()
                    io += disk.write_bytes
                    reads += disk.read_bytes
                    times = proc.cpu_times()
                    seconds = times.user + times.system
                    delta = seconds - previous.get(proc.pid, 0)
                    consumed += delta
                    family = "host" if proc.name().startswith("digital-asset") else "web/media"
                    row = breakdown.setdefault(family, [0, 0, 0, 0])
                    for i, size in enumerate((info.rss, info.pss, info.uss, delta)):
                        row[i] += size
                    previous[proc.pid] = seconds
            if rss:
                if trace_resources:
                    resources.setdefault(stage, []).append((descriptors, threads, processes))
                for family, values in breakdown.items():
                    families.setdefault((stage, family), []).append(values)
                samples.append((stage, time.monotonic() - start, rss / 1048576,
                                consumed, pss / 1048576, io/1048576, reads/1048576))
        except psutil.Error:
            pass
        time.sleep(.2)


thread = threading.Thread(target=monitor)
thread.start()
for line in app.stdout:
    if line.startswith("MARK "):
        stage = line.strip()[5:]
    if line.startswith("NATIVE_SMOKE_PASSED"):
        passed = True
    print(round(time.monotonic() - start, 3), line.strip(), flush=True)
thread.join()
for key in dict.fromkeys(s[0] for s in samples):
    group = [s for s in samples if s[0] == key]
    if len(group) > 1:
        cpu = 100 * (group[-1][3] - group[0][3]) / (group[-1][1] - group[0][1])
        print(key, "CPU %", round(cpu, 2), "mean/peak RSS MiB",
              round(statistics.mean(s[2] for s in group), 1),
              round(max(s[2] for s in group), 1), "PSS mean",
              round(statistics.mean(s[4] for s in group), 1),
              "writes MiB", round(group[-1][5]-group[0][5],2),
              "peak CPU", round(max(100*(b[3]-a[3])/(b[1]-a[1]) for a,b in zip(group,group[1:])),1),
              "reads MiB", round(group[-1][6]-group[0][6],2))
for (key, family), group in families.items():
    if len(group) > 1:
        print(key, family, "mean RSS/PSS/USS MiB",
              *(round(statistics.mean(col)/1048576, 1) for col in list(zip(*group))[:3]),
              "sampled CPU s", round(sum(row[3] for row in group), 2))
for key, group in resources.items():
    print(key, "FD/threads/processes peak", *(max(col) for col in zip(*group)), "last", *group[-1])
sys.exit(app.wait() or int(not passed))
