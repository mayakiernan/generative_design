#!/usr/bin/env bash
# One command from a committed branch to the live Slot Studio site (slot-studio-alpha), in about 25 seconds.
#   npm run studio:ship
# Guards, so speed never costs anyone's work:
#   - the working tree must be committed (what is live is always a commit you can find again);
#   - the commit must contain origin/main, so a deploy never drops what others merged (rebase first if not).
# Then: push the branch in the background, build here, and deploy the build to production.
set -euo pipefail
t0=$(date +%s)
root=$(git rev-parse --show-toplevel)
cd "$root"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "ship: commit your changes first (git status shows uncommitted edits)." >&2; exit 1
fi
git fetch -q origin main
if ! git merge-base --is-ancestor origin/main HEAD; then
  echo "ship: this branch is missing commits from origin/main. Run: git rebase origin/main  (then ship again)." >&2; exit 1
fi

# The Vercel link is untracked: borrow it from any worktree that has it.
link=deploy/slot-studio/.vercel/project.json
if [ ! -f "$link" ]; then
  src=$(git worktree list --porcelain | awk '/^worktree /{print $2}' | while read -r w; do [ -f "$w/$link" ] && { echo "$w/$link"; break; }; done)
  [ -n "$src" ] || { echo "ship: no deploy/slot-studio/.vercel link found; run 'vercel link' in deploy/slot-studio once." >&2; exit 1; }
  mkdir -p deploy/slot-studio/.vercel && cp "$src" "$link"
fi

rev=$(git rev-parse --short HEAD); branch=$(git rev-parse --abbrev-ref HEAD)
push_log=$(mktemp)
if [ "$branch" != "HEAD" ]; then (git push -q origin "$branch" >"$push_log" 2>&1 || echo "push failed" >>"$push_log") & fi

echo "ship: building $rev ($branch)…"
npm run -s studio:build >/dev/null 2>"$push_log.build" || { cat "$push_log.build" >&2; exit 1; }
echo "ship: deploying…"
out=$(cd deploy/slot-studio && vercel deploy --prod --yes 2>&1) || { echo "$out" >&2; exit 1; }
wait || true
url=$(echo "$out" | grep -o 'https://slot-studio-alpha.vercel.app' | head -1)
id=$(echo "$out" | grep -o 'dpl_[A-Za-z0-9]*' | head -1)
echo "ship: $rev live at ${url:-?} ($id) in $(( $(date +%s) - t0 )) s"
[ -s "$push_log" ] && { echo "ship: git push said:"; cat "$push_log"; }
rm -f "$push_log" "$push_log.build"
