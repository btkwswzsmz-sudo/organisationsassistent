#!/bin/bash
# Richtet die Spracheingabe auf dem Mac ein: whisper.cpp + ffmpeg (Homebrew) und ein deutschfähiges Modell.
# Alles läuft lokal; Aufnahmen verlassen den Rechner nicht.
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BREW="$(command -v brew || echo /opt/homebrew/bin/brew)"
"$BREW" install whisper-cpp ffmpeg
PREFIX="$("$BREW" --prefix)"
WHISPER="$PREFIX/bin/whisper-cli"
[ -x "$WHISPER" ] || WHISPER="$PREFIX/bin/whisper-cpp"
FFMPEG="$PREFIX/bin/ffmpeg"

MODEL_DIR="$HOME/Library/Application Support/Organisationsassistent/models"
MODEL="$MODEL_DIR/ggml-large-v3-turbo-q5_0.bin"
mkdir -p "$MODEL_DIR"
if [ ! -s "$MODEL" ]; then
  echo "Lade Sprachmodell (ca. 550 MB) …"
  curl -fL --progress-bar -o "$MODEL.part" \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
  mv "$MODEL.part" "$MODEL"
fi

cd "$APP_DIR"
[ -f .env ] || cp .env.example .env
set_env() { grep -v "^$1=" .env > .env.tmp || true; echo "$1=$2" >> .env.tmp; mv .env.tmp .env; }
set_env WHISPER_MODEL "$MODEL"
set_env WHISPER_CMD "$WHISPER"
set_env FFMPEG_CMD "$FFMPEG"
set_env WHISPER_LANG de

# Laufenden Hintergrunddienst neu starten, damit er die Einstellungen übernimmt
launchctl kickstart -k "gui/$(id -u)/de.organisationsassistent.server" 2>/dev/null || true
echo "Spracheingabe eingerichtet."
