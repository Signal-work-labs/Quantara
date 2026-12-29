"""Lay the narration clips on the walkthrough video: each clip starts when its step's bar appears.

usage (from frontend/): python3 -I demo/narration/mix.py demo/out/VIDEO.webm demo/out/walk/timings.json OUT.mp4
Clips come from demo/out/voice/ (voice.py). Needs ffmpeg: FFMPEG=/path/to/ffmpeg, else the one on PATH.
The video starts a moment before the test's clock; that offset is found from the first frame of the dark title card.
"""
import json
import os
import pathlib
import re
import subprocess
import sys

FF = os.environ.get("FFMPEG", "ffmpeg")
CLIPS = pathlib.Path(__file__).resolve().parents[1] / "out/voice"
video, timings, out = sys.argv[1], json.loads(pathlib.Path(sys.argv[2]).read_text()), sys.argv[3]

# First frame where the top-left corner is the title card's dark green: that is timings' 'intro'
probe = subprocess.run([FF, "-v", "info", "-t", "40", "-i", video, "-vf",
                        "crop=200:200:0:0,signalstats,metadata=print:key=lavfi.signalstats.YAVG", "-f", "null", "-"],
                       capture_output=True, text=True).stderr
frames = re.findall(r"pts_time:([\d.]+)\s*\n[^\n]*lavfi.signalstats.YAVG=([\d.]+)", probe)
card_at = next(float(t) for t, y in frames if float(y) < 60)
intro = next(t["at"] for t in timings if t["key"] == "intro")
offset = card_at - intro
assert -1 < offset < 5, offset
print(f"title card at {card_at:.2f}s in the video, {intro:.2f}s on the test clock: offset {offset:.2f}s")

inputs, filters = [], []
for i, t in enumerate(timings):
    inputs += ["-i", str(CLIPS / f"{t['key']}.aiff")]
    ms = max(0, round((t["at"] + offset + 0.25) * 1000))
    filters.append(f"[{i + 1}:a]aresample=48000,adelay={ms}|{ms}[a{i}]")
mix = "".join(f"[a{i}]" for i in range(len(timings)))
filters.append(f"{mix}amix=inputs={len(timings)}:normalize=0,volume=1.25,apad[voice]")
subprocess.run([FF, "-v", "error", "-y", "-i", video, *inputs, "-filter_complex", ";".join(filters),
                "-map", "0:v", "-map", "[voice]", "-shortest", "-c:v", "libx264", "-preset", "medium", "-crf", "22",
                "-pix_fmt", "yuv420p", "-r", "25", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out], check=True)
print("wrote", out)
