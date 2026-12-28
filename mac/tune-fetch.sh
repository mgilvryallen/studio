#!/bin/zsh
# tune-fetch: save the audio of a video (YouTube and most other sites) as m4a into iCloud Drive,
# where Tune Studio on the iPhone (folder still named Tutor) can open it from Files.
#
# Needs yt-dlp and ffmpeg, installed once with Homebrew:   brew install yt-dlp ffmpeg
# (Not installed by Claude: that's your call.)
#
# Use:
#   tune-fetch https://www.youtube.com/watch?v=...      one video
#   tune-fetch "Sally Goodin fiddle"                     first search hit
#   tune-fetch -n 5 "Sally Goodin fiddle"                first 5 hits
#
# Only for recordings you have the right to keep for personal practice.
set -e
OUT="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Tutor"
N=1
if [[ "$1" == "-n" ]]; then N="$2"; shift 2; fi
[[ -z "$1" ]] && { echo "usage: tune-fetch [-n count] URL-or-search-words"; exit 1; }
command -v yt-dlp >/dev/null || { echo "yt-dlp isn't installed. Run: brew install yt-dlp ffmpeg"; exit 1; }
mkdir -p "$OUT"
if [[ "$1" == http* ]]; then TARGET="$1"; else TARGET="ytsearch${N}:$*"; fi
yt-dlp -x --audio-format m4a --audio-quality 0 --no-playlist \
  -o "$OUT/%(title).80s [%(id)s].%(ext)s" "$TARGET"
echo "Saved to iCloud Drive > Tutor. On the phone: Tune Studio > Open a recording > Browse > iCloud Drive > Tutor."
