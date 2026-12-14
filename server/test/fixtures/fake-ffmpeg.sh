#!/bin/bash
# Testersatz für ffmpeg: kopiert Eingabe ($6) nach Ausgabe (letztes Argument)
in=""; for ((i=1;i<=$#;i++)); do if [ "${!i}" = "-i" ]; then j=$((i+1)); in="${!j}"; fi; done
cp "$in" "${@: -1}"
