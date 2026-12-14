#!/bin/bash
# Richtet den Organisationsassistenten als Hintergrunddienst auf dem Mac ein.
# Danach läuft die App automatisch nach dem Anmelden unter http://localhost:3000
# und kann in Safari über „Ablage > Zum Dock hinzufügen“ als App ins Dock gelegt werden.
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="de.organisationsassistent.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/Organisationsassistent"
NODE_BIN="$(command -v node || true)"
[ -z "$NODE_BIN" ] && [ -x /opt/homebrew/bin/node ] && NODE_BIN=/opt/homebrew/bin/node
[ -z "$NODE_BIN" ] && { echo "Node.js nicht gefunden"; exit 1; }

cd "$APP_DIR"
[ -f .env ] || cp .env.example .env
# Im App-Betrieb liefert der Server die Web-App selbst auf Port 3000 aus.
if grep -q '^APP_ORIGIN=' .env; then
  sed -i '' 's#^APP_ORIGIN=.*#APP_ORIGIN=http://localhost:3000#' .env
else
  echo 'APP_ORIGIN=http://localhost:3000' >> .env
fi

echo "Baue die App …"
PATH="$(dirname "$NODE_BIN"):$PATH" npm install --no-audit --no-fund
PATH="$(dirname "$NODE_BIN"):$PATH" npm run build

mkdir -p "$LOG_DIR" "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>--env-file-if-exists=$APP_DIR/.env</string>
    <string>$APP_DIR/server/dist/index.js</string>
  </array>
  <key>WorkingDirectory</key><string>$APP_DIR/server</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG_DIR/server.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/server.log</string>
</dict>
</plist>
PLIST

# Dienst neu laden. Nach "bootout" braucht launchd einen Moment, sonst schlägt "bootstrap" fehl.
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
for i in $(seq 1 20); do
  launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || break
  sleep 0.5
done
launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || { sleep 2; launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl kickstart -k "gui/$(id -u)/$LABEL"; }
for i in $(seq 1 20); do curl -fsS http://localhost:3000/api/health >/dev/null 2>&1 && break; sleep 0.5; done
if curl -fsS http://localhost:3000/api/health >/dev/null; then
  echo "Fertig: Die App läuft unter http://localhost:3000 und startet künftig automatisch."
else
  echo "Der Dienst ist eingerichtet, antwortet aber noch nicht. Log: $LOG_DIR/server.log"
fi
