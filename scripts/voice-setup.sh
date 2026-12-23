#!/usr/bin/env bash
# Installs the voice note tools on a GitHub Actions runner: Piper, a local open source speech engine,
# the Joe voice and ffmpeg with MP3 support. Adds PIPER_BIN and PIPER_VOICE to $GITHUB_ENV for later steps.
# The Joe voice, a warm male voice, is trained on a CC0 dataset, so the audio it makes may be shared
# freely. Piper itself is GPL 3.0 and only runs here, it is not shipped.
set -euo pipefail

: "${GITHUB_ENV:?Run this inside GitHub Actions.}"
dir="${RUNNER_TEMP:-/tmp}/pawl-voice"
mkdir -p "$dir"

echo "::group::Piper"
python3 -m venv "$dir/venv"
"$dir/venv/bin/pip" install --quiet --disable-pip-version-check "piper-tts==1.9.2"
echo "::endgroup::"

echo "::group::The Joe voice"
base="https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/joe/medium"
curl --proto "=https" --proto-redir "=https" --tlsv1.2 -sSfL --retry 3 -o "$dir/en_US-joe-medium.onnx" "$base/en_US-joe-medium.onnx"
curl --proto "=https" --proto-redir "=https" --tlsv1.2 -sSfL --retry 3 -o "$dir/en_US-joe-medium.onnx.json" "$base/en_US-joe-medium.onnx.json"
# The voice is pinned by its hash, so a changed file never speaks for Pawl unnoticed.
(cd "$dir" && sha256sum --check --strict - <<'SUMS'
abf4b998e34045cbd00eaf050de2de620f81ded6eb8b85a24b022a1c2b3f08d2  en_US-joe-medium.onnx
9b91a652090ffa8a49e36569afa9acc8ead2b3a22a950e8e6ca11914f3e85d56  en_US-joe-medium.onnx.json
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
  echo "PIPER_VOICE=$dir/en_US-joe-medium.onnx"
} >> "$GITHUB_ENV"
echo "Voice tools ready: $("$dir/venv/bin/piper" --version 2>/dev/null || echo piper), $(ffmpeg -version | head -1 | cut -d' ' -f1-3)"
