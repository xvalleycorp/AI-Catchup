#!/bin/zsh
# Installs the AI Catchup reader as a launchd job for the current user (run on the Mac Studio M5).
#   ./install.sh            install or update, runs every 15 minutes
#   ./install.sh uninstall  remove the job
set -euo pipefail

LABEL="io.dxa.catchup-agent"
HERE="$(cd "$(dirname "$0")" && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/dxa-catchup-agent.log"
INTERVAL="${INTERVAL:-900}"

if [[ "${1:-}" == "uninstall" ]]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Đã gỡ $LABEL."
  exit 0
fi

NODE="$(command -v node || true)"
[[ -n "$NODE" ]] || { echo "Cần Node.js 20 trở lên (brew install node)."; exit 1; }
"$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' || { echo "Cần Node.js 20 trở lên."; exit 1; }
[[ -f "$HERE/agent.env" ]] || { echo "Thiếu $HERE/agent.env: cp agent.env.example agent.env rồi điền AGENT_TOKEN."; exit 1; }
chmod 600 "$HERE/agent.env"

mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$HERE/catchup-agent.mjs</string></array>
  <key>WorkingDirectory</key><string>$HERE</string>
  <key>StartInterval</key><integer>$INTERVAL</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Đã cài $LABEL, chạy mỗi $((INTERVAL / 60)) phút. Nhật ký: $LOG"
echo "Xem: tail -f $LOG"
