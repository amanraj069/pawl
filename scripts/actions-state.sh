#!/usr/bin/env bash
# Carries a night between the two parts of the Night workflow, and publishes what the crew wrote.
#   pack     encrypts runs/$NIGHT, ladder.json and Omega's store key for the second part, and says whether
#            the report is out
#   unpack   restores them on the fresh machine
#   publish  commits them to a branch from the latest main, with the crew's ladder joined to main's,
#            and opens a PR, after checking for tokens and the target's name
# Artifacts of a public repo can be downloaded by anyone, so the state is encrypted with PAWL_STATE_KEY.
set -euo pipefail

: "${NIGHT:?NIGHT is not set}"
dir="runs/$NIGHT"
state="$RUNNER_TEMP/night-state.enc"
cipher=(-aes-256-cbc -pbkdf2 -iter 200000 -md sha256)
store_key=.omega/store.key

case "${1:-}" in
  pack)
    : "${PAWL_STATE_KEY:?PAWL_STATE_KEY is not set. Add a long random repository secret.}"
    reported=false
    if [[ -f "$dir/morning-report.md" ]]; then reported=true; fi
    echo "reported=$reported" >> "$GITHUB_OUTPUT"
    mkdir -p "$dir"
    # Omega encrypts the crew's stored sessions with this machine's store key. The second part needs the
    # same key to resume a batch that was under way at the hand off.
    key=()
    if [[ -f "$HOME/$store_key" ]]; then key=(-C "$HOME" "$store_key"); fi
    tar -czf - "$dir" ladder.json ${key[@]+"${key[@]}"} | openssl enc -e "${cipher[@]}" -salt -pass env:PAWL_STATE_KEY -out "$state"
    echo "Saved $dir for the second part, report written: $reported"
    ;;
  unpack)
    : "${PAWL_STATE_KEY:?PAWL_STATE_KEY is not set. Add a long random repository secret.}"
    openssl enc -d "${cipher[@]}" -pass env:PAWL_STATE_KEY -in "$state" | tar -xzf -
    if [[ -f "$store_key" ]]; then
      mkdir -p "$HOME/.omega"
      mv -f "$store_key" "$HOME/$store_key"
      chmod 600 "$HOME/$store_key"
      rmdir .omega
    fi
    echo "Restored $dir"
    ;;
  publish)
    : "${GITHUB_TOKEN:?PAWL_GITHUB_TOKEN is not set}"
    : "${TARGET_REPO:?TARGET_REPO is not set}"
    if [[ ! -d "$dir" ]]; then
      echo "The crew wrote no night folder, so there is nothing to publish"
      exit 0
    fi
    branch="night-$NIGHT"
    git config user.name "github-actions[bot]"
    git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
    # Main may have moved while the crew ran: the hourly recorder writes decisions and promotions to
    # ladder.json. Start the branch from the latest main and join the crew's ladder with that one, so
    # the PR never takes a decision or promotion back.
    crew_ladder="$RUNNER_TEMP/crew-ladder.json"
    cp ladder.json "$crew_ladder"
    git checkout --quiet -- ladder.json
    git fetch --quiet origin main
    git switch --quiet -c "$branch" origin/main
    node --disable-warning=ExperimentalWarning scripts/join-ladder.ts "$crew_ladder" ladder.json
    # .state holds raw state and is ignored by git, so only what the crew scrubbed is added.
    git add "$dir" ladder.json
    if git diff --cached --quiet; then
      echo "Nothing new in $dir"
      exit 0
    fi
    # Read from a file, not a pipe: with pipefail, grep -q stopping early would fail the pipe and skip the check.
    staged="$RUNNER_TEMP/staged.diff"
    git diff --cached > "$staged"
    if grep -Eq 'ghp_|github_pat_|gho_|sqp_|squ_|sqa_|sk-ant-|[0-9]{8,10}:AA[0-9A-Za-z_-]{30,}' "$staged"; then
      echo "Something that looks like a token is in what the crew wrote, so nothing is published" >&2
      exit 1
    fi
    if grep -qiF -- "${TARGET_REPO#*/}" "$staged"; then
      echo "The target's name is in what the crew wrote, so nothing is published" >&2
      exit 1
    fi
    git commit --quiet -m "ADD: logs, receipts and report of the night $NIGHT"
    # The credential helper from actions-setup.sh hands git the token, so it is never in a URL.
    git push --quiet --force origin "HEAD:refs/heads/$branch"
    if [[ -n "$(gh pr list --head "$branch" --state open --json number -q '.[].number')" ]]; then
      echo "The PR for $branch is already open and now has the latest files"
      exit 0
    fi
    gh pr create --base main --head "$branch" --title "Crew writes from the night $NIGHT" --body "Everything the crew wrote during the night $NIGHT, unchanged: logs, receipts, the morning report and the ladder. Opened by the Night workflow, run $GITHUB_RUN_ID. Merge it to keep the record."
    ;;
  *)
    echo "Usage: actions-state.sh pack | unpack | publish" >&2
    exit 1
    ;;
esac
