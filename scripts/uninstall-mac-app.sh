#!/bin/bash
# Entfernt den Hintergrunddienst wieder (Daten in der Datenbank bleiben erhalten).
LABEL="de.organisationsassistent.server"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "Hintergrunddienst entfernt."
