#!/usr/bin/env bash
# Release notes for a Barmaja build, in upstream's format (scripts/generate-release-notes.ts):
# header, Barmaja highlights, upstream's highlights for each nightly it moves past,
# then the full lists folded in one <details> (the app shows only what is above it).
# A commit becomes a highlight through a trailer: `Release-note: Short name | One sentence.`
# A feat commit without one is listed by its subject.
# Usage: fork-release-notes.sh <version> <commit>
# Needs upstream nightly tags and this repo's release tags fetched.
set -euo pipefail

version="$1"
head="$2"
base="v${version%.*.*}"
repo="${GITHUB_REPOSITORY:-an4s911/barmaja}"

prev="$(git tag -l 'v*.anas.*' 'v*.barmaja.*' | grep -vxF "v$version" | sort -V | tail -1 || true)"
prev_base="${prev%.*.*}"

# subject<US>author<US>short sha<US>release note, oldest first.
commits() {
  # A blank line before Co-Authored-By puts Release-note outside Git's final trailer block.
  git log --reverse --no-merges -z --format='%s%x1f%an%x1f%h%x1f%n%b' "$1" |
    awk -v RS='\0' -F '\n' '{
      note = ""
      for (i = 2; i <= NF; i++) {
        if (tolower($i) ~ /^release-note:[[:space:]]*[^|[:space:]][^|]*\|[[:space:]]*[^[:space:]]/) {
          note = $i
          sub(/^[^:]+:[[:space:]]*/, "", note)
        }
      }
      print $1 note
    }'
}

current="$(commits "$base..$head")"
previous_subjects=""
if [[ -n "$prev" ]]; then
  previous_subjects="$(commits "$prev_base..$prev" | cut -d$'\x1f' -f1)"
fi

highlights=()
changelog=()
authors=()
changes=0
fixes=0
perfs=0
while IFS=$'\x1f' read -r subject author sha note; do
  [[ -z "$subject" ]] && continue
  grep -qxF "$subject" <<<"$previous_subjects" && continue
  changelog+=("* ${subject% \[skip ci\]} by $author in [\`$sha\`](https://github.com/$repo/commit/$sha)")
  type="$(sed -nE 's/^([a-z]+)(\([^)]*\))?!?: .*/\1/p' <<<"$subject")"
  [[ "$type" == feat || "$type" == fix || "$type" == perf ]] || continue
  changes=$((changes + 1))
  grep -qxF "$author" <<<"$(printf '%s\n' "${authors[@]:-}")" || authors+=("$author")
  if [[ -n "$note" ]]; then
    label="${note%%|*}"
    detail="${note#*|}"
    label="$(sed -E 's/^ +| +$//g; s/\.$//' <<<"$label")"
    detail="$(sed -E 's/^ +| +$//g' <<<"$detail")"
    highlight="- **$label.** $detail"
    grep -qxF -- "$highlight" <<<"$(printf '%s\n' "${highlights[@]:-}")" || highlights+=("$highlight")
  elif [[ "$type" == feat ]]; then
    label="$(sed -E 's/^[a-z]+(\([^)]*\))?!?: //; s/^./\U&/; s/\.$//' <<<"$subject")"
    highlights+=("- $label.")
  elif [[ "$type" == fix ]]; then
    fixes=$((fixes + 1))
  else
    perfs=$((perfs + 1))
  fi
done <<<"$current"

plural() { if [[ "$1" == 1 ]]; then echo "$1 $2"; else echo "$1 $2s"; fi; }

upstream_link() { echo "[$1](https://github.com/pingdotgg/t3code/releases/tag/$1)"; }
upstream="$(upstream_link "$base")"

# Upstream nightlies this release moves past, newest first: (prev_base, base].
upstream_tags=()
if [[ -n "$prev" && "$base" != "$prev_base" ]]; then
  while read -r tag; do
    [[ -n "$tag" ]] && upstream_tags+=("$tag")
  done < <(git tag -l 'v*-nightly.*' | grep -Ev '\.(anas|barmaja)\.' | sort -rV |
    awk -v base="$base" -v prev="$prev_base" '$0 == base { on = 1 } $0 == prev { exit } on')
elif [[ -z "$prev" ]]; then
  upstream_tags=("$base")
fi


# The app's update popover (apps/desktop/src/updates/releaseNotes.ts) reads the part above
# <details>: the first "v… · …" line is its link label, "- " lines are bullets, one
# "### Plus N more" line is the footer, and headings are skipped. Any other line is an
# intro paragraph that replaces the bullets, so everything here is a bullet or a heading.
upstream_changes=0
upstream_sections=""
first=1
for tag in "${upstream_tags[@]}"; do
  body="$(gh release view "$tag" -R pingdotgg/t3code --json body -q .body 2>/dev/null || true)"
  summary="$(awk '/<details>/ { exit } { print }' <<<"$body" | sed -E 's/@([A-Za-z0-9-]+)/\1/g')"
  stats="$(sed -nE '1s/^\*\*v[^*]+\*\* · //p' <<<"$summary")"
  upstream_changes=$((upstream_changes + $(grep -oE '^[0-9]+' <<<"$stats" || echo 0)))
  upstream_sections+="## Upstream $(upstream_link "$tag")${stats:+ · $stats}"$'\n\n'
  # Upstream's "Plus N more" stays the footer for the newest nightly only; older ones become headings.
  upstream_sections+="$(sed '1d' <<<"$summary" | awk -v first="$first" '
    /^[[:space:]]*$/ || /^- / { print; next }
    /^### Plus / { print (first ? $0 : "#" $0); next }
    /^#/ { print; next }
    { print "- " $0 }')"$'\n\n'
  first=0
done

header="**v$version** · $(plural "$changes" "Barmaja change")"
((upstream_changes > 0)) && header+=" · $(plural "$upstream_changes" "upstream change")"
echo "$header"
echo

remaining=$((fixes + perfs))
kind=""
if ((remaining > 0)); then
  if ((perfs == 0)); then
    kind="$( ((fixes == 1)) && echo "bug fix" || echo "bug fixes")"
  elif ((fixes == 0)); then
    kind="$( ((perfs == 1)) && echo "performance improvement" || echo "performance improvements")"
  else
    kind="bug fixes and performance improvements"
  fi
fi

if ((${#highlights[@]} > 0 || remaining > 0)); then
  echo "## Barmaja"
  echo
  if ((${#highlights[@]} > 0)); then printf '%s\n' "${highlights[@]:0:7}"; fi
  if ((remaining > 0)); then
    if ((${#highlights[@]} > 0)); then echo "- Plus $remaining more $kind."; else echo "- $remaining $kind."; fi
  fi
else
  echo "## No Barmaja changes in this release"
fi
echo
if [[ -n "$upstream_sections" ]]; then
  printf '%s' "$upstream_sections"
else
  printf '## Based on upstream %s\n\n' "$upstream"
fi

echo "<details>"
echo "<summary>Full changelog</summary>"
echo
echo "### Barmaja"
echo
if ((${#changelog[@]} > 0)); then
  printf '%s\n' "${changelog[@]}"
else
  echo "No fork commits since the previous release."
fi
echo
for tag in "${upstream_tags[@]}"; do
  echo "Upstream changes: $(upstream_link "$tag")"
done
echo
echo "</details>"
echo
echo "Barmaja is an unofficial fork based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. See [what's different from upstream](https://github.com/$repo/blob/main/.github/FORK_CHANGES.md)."
