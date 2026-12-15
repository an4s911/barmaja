#!/usr/bin/env bash
# Prints the newest upstream nightly tag merged into <commit>.
# `git describe` can't be used: after a merge it may pick an older tag.
set -euo pipefail
for tag in $(git tag -l 'v*-nightly.*' | grep -Ev '\.(anas|barmaja)\.' | sort -rV); do
  if git merge-base --is-ancestor "$tag" "$1"; then
    echo "$tag"
    exit 0
  fi
done
exit 1
