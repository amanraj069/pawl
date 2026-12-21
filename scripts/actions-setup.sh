#!/usr/bin/env bash
# Prepares a fresh GitHub Actions runner for one part of a night, from the Pawl checkout:
# Tirion signed in to the Claude plan, a new local SonarQube with the candidates profile,
# and a clone of the target app. Settings it makes are added to $GITHUB_ENV for later steps.
set -euo pipefail

: "${TARGET_REPO:?TARGET_REPO is not set. Add it as a repository secret.}"
: "${GITHUB_TOKEN:?PAWL_GITHUB_TOKEN is not set. Add it as a repository secret.}"
: "${CLAUDE_CODE_OAUTH_TOKEN:?CLAUDE_CODE_OAUTH_TOKEN is not set. Make one with claude setup-token and add it as a repository secret.}"
: "${CLAUDE_ACCOUNT:?CLAUDE_ACCOUNT is not set. Add accountUuid, emailAddress and organizationUuid from oauthAccount in ~/.claude.json as a JSON repository secret.}"
: "${GITHUB_ENV:?Run this inside GitHub Actions.}"

# The log of a public repo is public. GitHub hides secret values, so hide the bare target name too.
name="${TARGET_REPO#*/}"
echo "::add-mask::$name"
echo "::add-mask::$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"

echo "::group::Tirion"
# Tirion runs the Claude plan through Claude Code, so Claude Code must be installed too.
npm install --global --no-audit --no-fund "@anthropic-ai/claude-code${CLAUDE_CODE_VERSION:+@$CLAUDE_CODE_VERSION}"
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh -s -- --no-app ${TIRION_VERSION:+--version "$TIRION_VERSION"}
export PATH="$HOME/.local/bin:$PATH"
echo "$HOME/.local/bin" >> "$GITHUB_PATH"
mkdir -p "$HOME/.tirion/config"
model="${TIRION_MODEL:-claude-opus-5-5}"
cat > "$HOME/.tirion/config/user-settings.toml" <<EOF
schema_version = 1

[permissions]
access = "auto"

[traces]
uploads_enabled = false

[provider_profiles.claude-plan]
default_build_base_model = "$model"
service = "claude_code"

[model_profiles.$model]
base_model = "$model"
provider_profile = "claude-plan"

[roles]
build = "$model"
selection_version = 1
EOF
# Tirion gets no token from the crew. It reads the Claude Code sign-in from ~/.claude, as on a laptop:
# the long lived token from claude setup-token, and the account it belongs to, which that token cannot look up.
mkdir -p "$HOME/.claude"
(umask 077 && node -e '
  const fs = require("node:fs");
  const year = 365 * 24 * 60 * 60 * 1000;
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN.trim();
  const { accountUuid, emailAddress, organizationUuid } = JSON.parse(process.env.CLAUDE_ACCOUNT);
  fs.writeFileSync(process.argv[1], JSON.stringify({ claudeAiOauth: { accessToken: token, refreshToken: null, expiresAt: Date.now() + year, scopes: ["user:inference"], subscriptionType: "max" } }));
  fs.writeFileSync(process.argv[2], JSON.stringify({ hasCompletedOnboarding: true, oauthAccount: { accountUuid, emailAddress, organizationUuid } }));
' "$HOME/.claude/.credentials.json" "$HOME/.claude.json")
tirion --version
# A status check passes even when the plan cannot run, so make Tirion do one tiny real task.
check="$(mktemp -d)"
git -C "$check" init --quiet
if ! env -i HOME="$HOME" PATH="$PATH" tirion --prompt "Create a file named ready.txt whose only content is the word ok" -C "$check" \
  --format jsonl --result-file "$check.json" --prompt-permission-mode fail-on-ask --access workspace --timeout 240 \
  --session-id "$(cat /proc/sys/kernel/random/uuid)" --in-process --no-memory-auto-save > /dev/null \
  || [[ "$(cat "$check/ready.txt" 2>/dev/null)" != ok* ]]; then
  echo "Tirion cannot use the Claude plan here. Check CLAUDE_CODE_OAUTH_TOKEN and CLAUDE_ACCOUNT." >&2
  exit 1
fi
rm -rf "$check" "$check.json"
echo "::endgroup::"

echo "::group::Local SonarQube"
# SonarQube's search engine needs more memory maps than a runner allows by default.
sudo sysctl -q -w vm.max_map_count=524288 fs.file-max=131072
docker compose up -d --wait sonarqube
url="http://localhost:${SONARQUBE_PORT:-9000}"
# A new server has admin/admin. Swap it for a random password, then make the crew's token.
password="$(openssl rand -hex 16)Aa1!"
echo "::add-mask::$password"
curl -fsS -o /dev/null -u admin:admin -X POST "$url/api/users/change_password" \
  --data-urlencode login=admin --data-urlencode previousPassword=admin --data-urlencode "password=$password"
token="$(curl -fsS -u "admin:$password" -X POST "$url/api/user_tokens/generate" --data-urlencode name=pawl-night \
  | node -e 'let d = ""; process.stdin.on("data", (c) => (d += c)).on("end", () => process.stdout.write(JSON.parse(d).token))')"
echo "::add-mask::$token"
{ echo "SONAR_LOCAL_URL=$url"; echo "SONAR_LOCAL_TOKEN=$token"; } >> "$GITHUB_ENV"
SONAR_LOCAL_URL="$url" SONAR_LOCAL_TOKEN="$token" npm run --silent setup-sonar
echo "::endgroup::"

echo "::group::Target app"
target="$RUNNER_TEMP/target"
# Git asks this helper for the token only when it talks to GitHub, so it is never in a URL or on disk.
# shellcheck disable=SC2016 # the token is read when git runs the helper, not now
git config --global credential.helper '!f() { test "$1" = get && echo username=x-access-token && echo "password=${GITHUB_TOKEN}"; }; f'
git clone --quiet "https://github.com/$TARGET_REPO.git" "$target"
# Install scripts stay off: they would run code from every package of the target inside the crew.
(cd "$target" && npm ci --ignore-scripts --no-audit --no-fund)
echo "TARGET_APP_PATH=$target" >> "$GITHUB_ENV"
echo "::endgroup::"
