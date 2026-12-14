#!/bin/bash
# Testersatz für whisper-cli: gibt einen festen Text aus und prüft, dass die WAV-Datei existiert
for ((i=1;i<=$#;i++)); do if [ "${!i}" = "-f" ]; then j=$((i+1)); f="${!j}"; fi; done
[ -f "$f" ] || exit 1
echo "  Frau Muster   wegen Nebenkosten zurückrufen "
