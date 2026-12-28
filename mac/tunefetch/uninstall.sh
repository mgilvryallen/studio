#!/bin/zsh
# Stop and remove Tune Fetch. Leaves yt-dlp, ffmpeg and Ollama alone.
PLIST="$HOME/Library/LaunchAgents/com.mgilvry.tunefetch.plist"
launchctl bootout gui/$UID "$PLIST" 2>/dev/null; rm -f "$PLIST"
TS=$(command -v tailscale || ls /Applications/Tailscale.app/Contents/MacOS/Tailscale 2>/dev/null)
[[ -n "$TS" ]] && "$TS" serve --https=8443 off 2>/dev/null
echo "Stopped. The program, key and cache are in ~/Library/Application Support/TuneFetch; delete that folder to remove them."
