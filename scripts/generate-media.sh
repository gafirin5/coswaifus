#!/usr/bin/env bash
# Generates all dummy media used by the demo with ffmpeg.
# Everything here is synthetic (gradients, tones, text) - no third-party content.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MEDIA="$ROOT/public/media"
FONT="/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_REG="/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
mkdir -p "$MEDIA/demo-1" "$MEDIA/demo-2" "$MEDIA/demo-3"

# --- demo-1: multi-rendition HLS + MP4 fallback -------------------------------
ffmpeg -y -hide_banner -loglevel error \
  -f lavfi -i "gradients=s=1280x720:c0=0x0b1020:c1=0x7c3aed:c2=0x06b6d4:x0=0:y0=720:x1=1280:y1=0:speed=0.04:d=24" \
  -f lavfi -i "sine=frequency=220:duration=24" \
  -f lavfi -i "sine=frequency=330:duration=24" \
  -filter_complex "[0:v]drawgrid=w=80:h=80:t=1:c=white@0.05,drawtext=fontfile='$FONT':text='DEMO REEL 01':fontsize=64:fontcolor=white:x=(w-text_w)/2:y=(h-text_h)/2,drawtext=fontfile='$FONT_REG':text='clean-room placeholder video':fontsize=26:fontcolor=white@0.8:x=(w-text_w)/2:y=(h-text_h)/2+70[v];[1:a][2:a]amix=inputs=2,volume=0.04,afade=t=in:d=1,afade=t=out:st=23:d=1[a]" \
  -map "[v]" -map "[a]" -c:v libx264 -preset veryfast -crf 24 -pix_fmt yuv420p \
  -c:a aac -b:a 96k -movflags +faststart -shortest "$MEDIA/demo-1/demo-1.mp4"

# HLS ladder: 360p + 720p, 4 second segments
mkdir -p "$MEDIA/demo-1/v0" "$MEDIA/demo-1/v1"
ffmpeg -y -hide_banner -loglevel error \
  -i "$MEDIA/demo-1/demo-1.mp4" \
  -filter_complex "[0:v]split=2[v1][v2];[v1]scale=w=640:h=360[v360];[v2]scale=w=1280:h=720[v720]" \
  -map "[v360]" -map 0:a -map "[v720]" -map 0:a \
  -c:v libx264 -preset veryfast -g 60 -keyint_min 60 -sc_threshold 0 \
  -b:v:0 500k -maxrate:v:0 550k -bufsize:v:0 1000k \
  -b:v:1 1400k -maxrate:v:1 1550k -bufsize:v:1 2800k \
  -c:a aac -b:a 96k \
  -f hls -hls_time 4 -hls_playlist_type vod -hls_flags independent_segments \
  -hls_segment_type mpegts -hls_segment_filename "$MEDIA/demo-1/v%v/seg_%03d.ts" \
  -master_pl_name master.m3u8 \
  -var_stream_map "v:0,a:0 v:1,a:1" \
  "$MEDIA/demo-1/v%v/index.m3u8"

ffmpeg -y -hide_banner -loglevel error -ss 4 -i "$MEDIA/demo-1/demo-1.mp4" \
  -frames:v 1 -q:v 3 "$MEDIA/demo-1/poster.jpg"

# --- demo-2: single MP4 -------------------------------------------------------
ffmpeg -y -hide_banner -loglevel error \
  -f lavfi -i "gradients=s=1280x720:c0=0x021617:c1=0x0e7490:c2=0x22d3ee:x0=640:y0=0:x1=640:y1=720:speed=0.06:d=16" \
  -f lavfi -i "sine=frequency=196:duration=16" \
  -filter_complex "[0:v]drawtext=fontfile='$FONT':text='OCEAN LOOP':fontsize=60:fontcolor=white:x=(w-text_w)/2:y=(h-text_h)/2,drawtext=fontfile='$FONT_REG':text='synthetic gradient footage':fontsize=24:fontcolor=white@0.8:x=(w-text_w)/2:y=(h-text_h)/2+66[v];[1:a]volume=0.04,afade=t=in:d=1,afade=t=out:st=15:d=1[a]" \
  -map "[v]" -map "[a]" -c:v libx264 -preset veryfast -crf 25 -pix_fmt yuv420p \
  -c:a aac -b:a 96k -movflags +faststart -shortest "$MEDIA/demo-2/demo-2.mp4"
ffmpeg -y -hide_banner -loglevel error -ss 3 -i "$MEDIA/demo-2/demo-2.mp4" \
  -frames:v 1 -q:v 3 "$MEDIA/demo-2/poster.jpg"

# --- demo-3: single MP4 -------------------------------------------------------
ffmpeg -y -hide_banner -loglevel error \
  -f lavfi -i "gradients=s=1280x720:c0=0x1c1006:c1=0xf97316:c2=0xdb2777:x0=0:y0=0:x1=1280:y1=720:speed=0.08:d=12" \
  -f lavfi -i "sine=frequency=262:duration=12" \
  -filter_complex "[0:v]drawtext=fontfile='$FONT':text='SUNSET LOOP':fontsize=60:fontcolor=white:x=(w-text_w)/2:y=(h-text_h)/2,drawtext=fontfile='$FONT_REG':text='synthetic gradient footage':fontsize=24:fontcolor=white@0.8:x=(w-text_w)/2:y=(h-text_h)/2+66[v];[1:a]volume=0.04,afade=t=in:d=1,afade=t=out:st=11:d=1[a]" \
  -map "[v]" -map "[a]" -c:v libx264 -preset veryfast -crf 25 -pix_fmt yuv420p \
  -c:a aac -b:a 96k -movflags +faststart -shortest "$MEDIA/demo-3/demo-3.mp4"
ffmpeg -y -hide_banner -loglevel error -ss 3 -i "$MEDIA/demo-3/demo-3.mp4" \
  -frames:v 1 -q:v 3 "$MEDIA/demo-3/poster.jpg"

du -sh "$MEDIA"/*
