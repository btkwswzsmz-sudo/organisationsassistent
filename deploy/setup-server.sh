#!/bin/bash
# Einmalige Grundeinrichtung eines frischen Ubuntu-24.04-Servers (als root ausführen).
# Firewall, automatische Sicherheitsupdates, Docker, restic, tägliches Backup.
set -euo pipefail
cd "$(dirname "$0")"
apt-get update
apt-get install -y ufw unattended-upgrades restic ca-certificates curl
# Firewall: nur SSH, HTTP, HTTPS
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
dpkg-reconfigure -f noninteractive unattended-upgrades
# Docker aus dem offiziellen Docker-Paketarchiv
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi
# Tägliches Backup um 03:15 Uhr (Serverzeit)
DIR=$(pwd)
cat > /etc/systemd/system/orga-backup.service <<UNIT
[Unit]
Description=Organisationsassistent Backup
After=docker.service
[Service]
Type=oneshot
ExecStart=$DIR/backup.sh
UNIT
cat > /etc/systemd/system/orga-backup.timer <<UNIT
[Unit]
Description=Tägliches Backup Organisationsassistent
[Timer]
OnCalendar=*-*-* 03:15:00
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now orga-backup.timer
echo "Grundeinrichtung fertig."
