#!/usr/bin/env bash
# macOS: schedules scripts/backup.sh every day at 03:30 with launchd.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO=$(pwd)
DIR=${BACKUP_DIR:-$HOME/mnubers-backups}
PLIST="$HOME/Library/LaunchAgents/com.mnubers.backup.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$DIR"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.mnubers.backup</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$REPO/scripts/backup.sh</string></array>
  <key>EnvironmentVariables</key><dict><key>BACKUP_DIR</key><string>$DIR</string></dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>30</integer></dict>
  <key>StandardOutPath</key><string>$DIR/backup.log</string>
  <key>StandardErrorPath</key><string>$DIR/backup.log</string>
</dict></plist>
PL
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"
echo "تم: نسخة احتياطية يومية الساعة 3:30 صباحاً إلى $DIR"
