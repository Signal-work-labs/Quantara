#!/usr/bin/env bash
# The Product Hunt video: records the walkthrough (1280x720, so text stays readable small) with each caption spoken, then lays the voice
# over the picture as a 1920x1080 MP4 (H.264 + AAC). macOS only (`say`). Needs ffmpeg: set FFMPEG, or have it on PATH.
#   VOICE=Rishi (default; `say -v '?'` lists others)   Output: demo/out/quantara-launch.mp4
set -euo pipefail
cd "$(dirname "$0")/.."
FFMPEG=${FFMPEG:-ffmpeg}
rm -rf demo/out
LAUNCH=1 node_modules/.bin/playwright test -c demo/playwright.config.ts
VIDEO=$(ls demo/out/*/video.webm | head -1)
node -e '
const cues = require("./demo/out/voice/cues.json")
const inputs = cues.flatMap(c => ["-i", c.file])
const delays = cues.map((c, i) => `[${i + 1}:a]adelay=${c.at}|${c.at}[a${i}]`)
const mix = `${delays.join(";")};${cues.map((_, i) => `[a${i}]`).join("")}amix=inputs=${cues.length}:normalize=0,loudnorm=I=-16:TP=-1.5,apad[voice]`
process.stdout.write(JSON.stringify([...inputs, "-filter_complex", mix]))
' > demo/out/voice/args.json
ARGS=(); while IFS= read -r a; do ARGS+=("$a"); done < <(node -e 'for (const a of require("./demo/out/voice/args.json")) console.log(a)')  # bash 3.2 has no mapfile
"$FFMPEG" -hide_banner -loglevel error -y -i "$VIDEO" "${ARGS[@]}" -map 0:v -map "[voice]" -shortest \
  -vf scale=1920:1080:flags=lanczos -c:v libx264 -preset slow -crf 20 -pix_fmt yuv420p -r 30 -c:a aac -b:a 160k -ar 48000 -ac 2 -movflags +faststart demo/out/quantara-launch.mp4
echo "demo/out/quantara-launch.mp4"
