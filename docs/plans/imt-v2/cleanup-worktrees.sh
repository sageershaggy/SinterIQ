#!/usr/bin/env bash
# Removes task worktrees whose branch is already merged into `sandbox`.
# Usage: bash cleanup-worktrees.sh p0-t03 p0-t05 ...   (task ids, never p1-t13 while it is building)
set -u
R=D:/Furquan/Projects
MAIN_NM="$R/SinterIQ/node_modules"
for t in "$@"; do
  W="$R/SinterIQ-$t"
  B="feat/imt-v2-$t"
  if [ ! -d "$W" ]; then echo "$t: no folder, skip"; continue; fi
  if ! git -C "$R/SinterIQ" merge-base --is-ancestor "$B" sandbox; then echo "$t: NOT in sandbox, skip"; continue; fi
  if [ -n "$(git -C "$W" status --porcelain --untracked-files=no)" ]; then echo "$t: uncommitted tracked changes, skip"; continue; fi
  if [ "$(git -C "$W" rev-parse HEAD)" != "$(git -C "$R/SinterIQ" rev-parse "$B")" ]; then echo "$t: HEAD differs from branch, skip"; continue; fi
  # Remove only the node_modules junction (rmdir on a junction deletes the link, not the target).
  if [ -e "$W/node_modules" ]; then
    cmd //c rmdir "$(cygpath -w "$W/node_modules")" >/dev/null 2>&1 || { echo "$t: could not remove junction, skip"; continue; }
  fi
  if [ ! -d "$MAIN_NM/express" ]; then echo "ABORT: main node_modules damaged after $t"; exit 1; fi
  git -C "$R/SinterIQ" worktree remove --force "$W" && echo "$t: removed" || echo "$t: worktree remove failed"
done
git -C "$R/SinterIQ" worktree prune
[ -d "$MAIN_NM/express" ] && echo "main node_modules OK"
