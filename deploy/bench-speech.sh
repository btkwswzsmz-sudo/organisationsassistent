#!/bin/bash
# Misst die Dauer der Spracherkennung im laufenden App-Container (keine Daten verlassen den Server).
# Nutzt eine künstliche 10-Sekunden-Aufnahme (Ton + Rauschen), damit es vor und nach einem Update vergleichbar ist.
# Aufruf auf dem Server: cd /opt/organisationsassistent/deploy && ./bench-speech.sh
set -euo pipefail
cd "$(dirname "$0")"
docker compose exec -T app sh -c '
  set -e
  f=/tmp/bench-$$.wav
  ffmpeg -hide_banner -loglevel error -y -f lavfi -i "sine=frequency=220:duration=10" -f lavfi -i "anoisesrc=d=10:a=0.05" \
    -filter_complex amix=inputs=2 -ar 16000 -ac 1 -c:a pcm_s16le "$f"
  T=""; [ -n "${WHISPER_THREADS:-}" ] && T="-t $WHISPER_THREADS"
  for mode in "Strahlsuche (bisher):-bs 5" "Schnell (greedy):-bs 1"; do
    name=${mode%%:*}; opt=${mode#*:}
    s=$(date +%s.%N); whisper-cli -m "$WHISPER_MODEL" -l de $T -nt -np $opt -f "$f" >/dev/null 2>&1; e=$(date +%s.%N)
    echo "$name: $(echo "$e - $s" | bc 2>/dev/null || awk "BEGIN{print $e-$s}") s"
  done
  rm -f "$f"
  echo "Prozessor: $(grep -m1 "model name" /proc/cpuinfo | cut -d: -f2) · Kerne: $(nproc) · avx2: $(grep -c avx2 /proc/cpuinfo)"
'
