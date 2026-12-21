#!/bin/sh
# Container start: gets the target app ready, then runs the given command, the night by default.
set -eu

if [ -z "${TARGET_REPO:-}" ]; then
  echo "TARGET_REPO is not set. Add it to .env as owner/repo." >&2
  exit 1
fi

# git asks this helper for a password only when the target repo is private.
# It reads GITHUB_TOKEN from the environment, so the token is never written to disk.
git config --global credential.helper \
  '!f() { test "$1" = get && echo username=x-access-token && echo "password=${GITHUB_TOKEN:-}"; }; f'

if [ ! -d "$TARGET_APP_PATH/.git" ]; then
  echo "Cloning $TARGET_REPO into $TARGET_APP_PATH"
  git clone --quiet "https://github.com/$TARGET_REPO.git" "$TARGET_APP_PATH"
fi

# The crew works from origin/main in throwaway worktrees. The clone only supplies Linux packages.
git -C "$TARGET_APP_PATH" fetch --quiet origin main
git -C "$TARGET_APP_PATH" checkout --quiet --detach origin/main

lock="$TARGET_APP_PATH/package-lock.json"
if [ ! -f "$lock" ]; then
  echo "The target app has no package-lock.json. Pawl installs the target with npm ci." >&2
  exit 1
fi
stamp="$TARGET_APP_PATH/node_modules/.pawl-lock-sha256"
want=$(sha256sum "$lock" | cut -d ' ' -f 1)
if [ "$(cat "$stamp" 2>/dev/null || true)" != "$want" ]; then
  echo "Installing the target app's packages"
  # Install scripts stay off: they would run code from every package of the target inside the crew.
  (cd "$TARGET_APP_PATH" && npm ci --ignore-scripts --no-audit --no-fund)
  echo "$want" > "$stamp"
fi

exec "$@"
