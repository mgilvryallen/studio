#!/bin/zsh
# Install Tune Fetch on the Mac mini. Asks before installing anything or changing Tailscale.
# Run from this folder:   zsh install.sh
set -e
HERE="${0:A:h}"
APP="$HOME/Library/Application Support/TuneFetch"
PLIST="$HOME/Library/LaunchAgents/com.mgilvry.tunefetch.plist"
PORT=8765; HTTPS_PORT=8443
ask() { read "reply?$1 [y/N] "; [[ "$reply" == [yY]* ]]; }
BREW=$(command -v brew || ls /opt/homebrew/bin/brew 2>/dev/null || true)
PY=$(command -v python3 || true)
[[ -z "$PY" ]] && { echo "python3 not found. Install Apple's command line tools (xcode-select --install) or: brew install python"; exit 1; }

missing=()
command -v yt-dlp >/dev/null || [[ -x /opt/homebrew/bin/yt-dlp ]] || missing+=(yt-dlp)
command -v ffmpeg >/dev/null || [[ -x /opt/homebrew/bin/ffmpeg ]] || missing+=(ffmpeg)
if (( ${#missing} )); then
  echo "Tune Fetch needs: ${missing[*]}"
  if [[ -n "$BREW" ]] && ask "Install ${missing[*]} with Homebrew now?"; then "$BREW" install ${missing[@]}
  else echo "Skipped. Install later with: brew install ${missing[*]}"; fi
fi

mkdir -p "$APP"
cp "$HERE/server.py" "$APP/server.py"
if [[ ! -f "$APP/config.json" ]]; then
  TOKEN=$("$PY" -c 'import secrets;print(secrets.token_urlsafe(12))')
  SAVE=""
  ICLOUD="$HOME/Library/Mobile Documents/com~apple~CloudDocs"
  if [[ -d "$ICLOUD" ]] && ask "Also keep a copy of each recording in iCloud Drive > Tutor?"; then SAVE="$ICLOUD/Tutor"; fi
  MODEL=qwen3:14b
  if command -v ollama >/dev/null && ! ollama list 2>/dev/null | grep -q '^qwen3:14b'; then
    echo "Models you have:"; ollama list 2>/dev/null | awk 'NR>1{print "  " $1}'
    read "MODEL?Model to use for vague requests [qwen3:14b]: "; MODEL=${MODEL:-qwen3:14b}
  fi
  "$PY" - "$APP/config.json" "$TOKEN" "$SAVE" "$MODEL" <<'PYEOF'
import json, sys
p, tok, save, model = sys.argv[1:5]
json.dump({"token": tok, "save_dir": save, "model": model}, open(p, "w"), indent=2)
PYEOF
fi
TOKEN=$("$PY" -c "import json;print(json.load(open('$APP/config.json'))['token'])")

cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.mgilvry.tunefetch</string>
  <key>ProgramArguments</key><array><string>$PY</string><string>$APP/server.py</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>$APP/log.txt</string>
</dict></plist>
PL
launchctl bootout gui/$UID "$PLIST" 2>/dev/null || true
launchctl bootstrap gui/$UID "$PLIST"
sleep 1
curl -s "http://127.0.0.1:$PORT/health" && echo

TS=$(command -v tailscale || ls /Applications/Tailscale.app/Contents/MacOS/Tailscale 2>/dev/null || true)
URL="http://127.0.0.1:$PORT (this Mac only)"
if [[ -n "$TS" ]]; then
  echo
  echo "To reach it from your phone, Tailscale can serve it over HTTPS to your own devices only."
  echo "Your tailnet needs MagicDNS and HTTPS certificates turned on (Tailscale admin > DNS)."
  if ask "Run: tailscale serve --bg --https=$HTTPS_PORT http://127.0.0.1:$PORT ?"; then
    "$TS" serve --bg --https=$HTTPS_PORT "http://127.0.0.1:$PORT"
    NAME=$("$TS" status --json | "$PY" -c 'import json,sys;print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
    URL="https://$NAME:$HTTPS_PORT"
  fi
fi
echo
echo "Tune Fetch is running. In Tune Studio > Fetch from my Mac > Settings, enter:"
echo "  Address: $URL"
echo "  Key:     $TOKEN"
echo "Log: $APP/log.txt    Remove: zsh uninstall.sh"
