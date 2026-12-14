#!/bin/bash
# Spracherkennung auf dem Server einrichten: lädt ein Whisper-Modell (einmalig, ca. 190 MB)
# und trägt es in deploy/.env ein. Audio verlässt den Server nicht.
# Standard: "small" (gute deutsche Erkennung, passt auf 1 vCPU / 2 GB). Anderes Modell: ./setup-speech.sh base
set -euo pipefail
cd "$(dirname "$0")"
SIZE=${1:-small}
FILE="ggml-$SIZE-q5_1.bin"
mkdir -p models
if [ ! -f "models/$FILE" ]; then
  curl -fL --retry 3 -o "models/$FILE.part" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$FILE"
  mv "models/$FILE.part" "models/$FILE"
fi
grep -q '^WHISPER_MODEL=' .env && sed -i "s#^WHISPER_MODEL=.*#WHISPER_MODEL=/models/$FILE#" .env || echo "WHISPER_MODEL=/models/$FILE" >> .env
grep -q '^WHISPER_LANG=' .env || echo "WHISPER_LANG=de" >> .env
grep -q '^WHISPER_THREADS=' .env || echo "WHISPER_THREADS=$(nproc)" >> .env
docker compose up -d --build
echo "Spracherkennung eingerichtet: $FILE"
