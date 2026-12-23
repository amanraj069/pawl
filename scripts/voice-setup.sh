#!/usr/bin/env bash
# Installs the voice note tools on a GitHub Actions runner: Piper, a local open source speech engine,
# the Alba voice and ffmpeg with MP3 support. Adds PIPER_BIN and PIPER_VOICE to $GITHUB_ENV for later steps.
# The Alba voice is trained on the Edinburgh Alba dataset and Hi-Fi TTS, both CC BY 4.0, so the audio
# it makes may be shared with credit. Piper itself is GPL 3.0 and only runs here, it is not shipped.
set -euo pipefail

: "${GITHUB_ENV:?Run this inside GitHub Actions.}"
dir="${RUNNER_TEMP:-/tmp}/pawl-voice"
mkdir -p "$dir"

echo "::group::Piper"
python3 -m venv "$dir/venv"
"$dir/venv/bin/pip" install --quiet --disable-pip-version-check "piper-tts==1.9.2"
echo "::endgroup::"

echo "::group::The Alba voice"
base="https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_GB/alba/medium"
curl --proto "=https" --proto-redir "=https" --tlsv1.2 -sSfL --retry 3 -o "$dir/en_GB-alba-medium.onnx" "$base/en_GB-alba-medium.onnx"
curl --proto "=https" --proto-redir "=https" --tlsv1.2 -sSfL --retry 3 -o "$dir/en_GB-alba-medium.onnx.json" "$base/en_GB-alba-medium.onnx.json"
# The voice is pinned by its hash, so a changed file never speaks for Pawl unnoticed.
(cd "$dir" && sha256sum --check --strict - <<'SUMS'
1f9da809b6da1ef4190bb5dd6cce4f4af803274539e9cf9e0693085150bac3d7  en_GB-alba-medium.onnx
ed4b1f015a8aae5eb26d4bdeed7b712c660f5698a0dd954aa6df9c8be60b900b  en_GB-alba-medium.onnx.json
SUMS
)
echo "::endgroup::"

if ! command -v ffmpeg >/dev/null; then
  echo "::group::ffmpeg"
  sudo apt-get update -qq && sudo apt-get install -y -qq ffmpeg >/dev/null
  echo "::endgroup::"
fi

{
  echo "PIPER_BIN=$dir/venv/bin/piper"
  echo "PIPER_VOICE=$dir/en_GB-alba-medium.onnx"
} >> "$GITHUB_ENV"
echo "Voice tools ready: $("$dir/venv/bin/piper" --version 2>/dev/null || echo piper), $(ffmpeg -version | head -1 | cut -d' ' -f1-3)"
