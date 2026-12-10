import json
import sys

sizes_path, results_path = sys.argv[1], sys.argv[2]

sizes = {}
for line in open(sizes_path):
    name, size = line.split()
    sizes[name.rsplit("/", 1)[-1]] = int(size)

mb = lambda b: f"{b / 1048576:.2f}"
base = sizes.get("baseline", 0)
print("### Stripped release binaries (lto, codegen-units=1, strip)\n")
print("| binary | bytes | MB | delta vs baseline (MB) |")
print("|---|---|---|---|")
for name, size in sizes.items():
    print(f"| {name} | {size} | {mb(size)} | {mb(size - base)} |")

cols = [
    "scenario", "protocol", "encoding", "security", "codecs", "ok", "connect_ms", "first_frame_ms", "session_s",
    "width", "height", "updates", "rects", "changed_ratio", "full_frame_equivalents", "bytes_rx",
    "rss_after_connect_kb", "peak_rss_kb", "cpu_session_s", "cpu_total_s", "error",
]
rows = []
for line in open(results_path):
    line = line.strip()
    if line.startswith("{"):
        rows.append(json.loads(line))
print("\n### Probe runs\n")
print("| " + " | ".join(cols) + " |")
print("|" + "---|" * len(cols))
for r in rows:
    print("| " + " | ".join(str(r.get(c, "")) for c in cols) + " |")
print("\n<details><summary>raw JSON</summary>\n\n```")
for r in rows:
    print(json.dumps(r))
print("```\n</details>")
