"""Speak each walkthrough step ("Title. Line") with the macOS Indian English voice, offline and free.

usage (from frontend/): python3 -I demo/narration/voice.py
Writes demo/narration/out/{intro,01..NN,outro}.aiff and durs.json ({"durs": {key: seconds}}) for NARRATION=.
"""
import json
import pathlib
import re
import subprocess

FRONTEND = pathlib.Path(__file__).resolve().parents[2]
OUT = FRONTEND / "demo/narration/out"  # not demo/out: Playwright empties that at the start of a run
VOICE = ["say", "-v", "Rishi", "-r", "185"]

spec = (FRONTEND / "demo/walkthrough.spec.ts").read_text()
q = r"""('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")"""  # a JS string in either quote


def js(literal: str) -> str:
    """A JS string literal's text ('it\\'s' or "it's" -> it's), without evaluating anything."""
    if literal[0] == "'":
        literal = '"' + literal[1:-1].replace("\\'", "'").replace('"', '\\"') + '"'
    return json.loads(literal)


steps = [(js(title), js(text)) for _, title, text in re.findall(rf"\{{ chip: {q}, title: {q}, text: {q}", spec)]
assert len(steps) > 30, f"found only {len(steps)} steps: has the STEPS format changed?"

lines = {"intro": "Quantara. A walkthrough of every page, from signing in to signing out. "
                  "The investor shown is the made-up demo account. Research and learning, not financial advice.",
         **{f"{i:02d}": f"{title}. {text}" for i, (title, text) in enumerate(steps, 1)},
         "outro": "Try the demo from the sign-in page, no account needed. Research and learning, not financial advice."}
OUT.mkdir(parents=True, exist_ok=True)
durs = {}
for key, line in lines.items():
    clip = OUT / f"{key}.aiff"
    subprocess.run([*VOICE, "-o", str(clip), line], check=True)
    info = subprocess.run(["afinfo", str(clip)], capture_output=True, text=True, check=True).stdout
    durs[key] = float(re.search(r"estimated duration: ([\d.]+)", info)[1])
(OUT / "durs.json").write_text(json.dumps({"durs": durs}, indent=1))
print(f"{len(durs)} clips, {sum(durs.values()):.0f} s, in {OUT}")
