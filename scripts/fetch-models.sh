#!/usr/bin/env bash
# Downloads the pose model the training station needs into web/public/models/.
#
# Source: the model bundles Google links from its MediaPipe Pose Landmarker
# guide (https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker,
# "Models" section), which are hosted at huggingface.co/litert-community.
# The model is not committed to the repository; run this once per machine.
#
#   bash scripts/fetch-models.sh          # lite (default, fastest)
#   bash scripts/fetch-models.sh full     # also the steadier "full" model
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="$here/web/public/models"
mkdir -p "$dest"

fetch() {
  local name="$1" repo="$2"
  local url="https://huggingface.co/litert-community/${repo}/resolve/main/${name}"
  local out="$dest/$name"
  if [ -s "$out" ]; then
    echo "已經有 ${name}，略過。"
    return
  fi
  echo "下載 $name"
  echo "  來源：$url"
  curl --fail --location --progress-bar --output "$out.part" "$url" || { rm -f "$out.part"; echo "下載失敗，請確認網路後再試一次。" >&2; exit 1; }
  # A model bundle is a few megabytes. Anything tiny is an error page, not a model.
  local size
  size=$(wc -c < "$out.part" | tr -d ' ')
  if [ "$size" -lt 1000000 ]; then
    rm -f "$out.part"
    echo "下載到的檔案只有 ${size} bytes，不是模型檔。請確認網路後再試一次。" >&2
    exit 1
  fi
  mv "$out.part" "$out"
  echo "  完成：${out}（$((size / 1024 / 1024)) MB）"
}

fetch pose_landmarker_lite.task MediaPipe-PoseLandmarker-Lite
if [ "${1:-}" = "full" ]; then
  fetch pose_landmarker_full.task MediaPipe-PoseLandmarker-Full
fi
echo "好了。重新整理訓練站的頁面即可。"
