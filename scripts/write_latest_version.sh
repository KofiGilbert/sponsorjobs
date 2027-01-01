#!/usr/bin/env bash
# Writes the newest full release's version (0.1.17) into VERSION on the latest-version branch, which
# sponsorjobs.ai's download buttons read. Needs gh signed in with write access, and REPO=owner/name.
set -euo pipefail
v="$(gh api "repos/$REPO/releases/latest" --jq .tag_name)"; v="${v#v}"
[[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "not a version: $v" >&2; exit 1; }
at="repos/$REPO/contents/VERSION"
if now="$(gh api "$at?ref=latest-version" --jq '.sha + " " + (.content | @base64d | rtrimstr("\n"))' 2>/dev/null)"; then
  [ "${now#* }" = "$v" ] && { echo "already $v"; exit 0; }
  gh api -X PUT "$at" -f branch=latest-version -f message="Newest version: $v" -f sha="${now%% *}" -f content="$(printf '%s\n' "$v" | base64)" >/dev/null
else
  # first time: a branch of its own with only this file
  tree="$(gh api "repos/$REPO/git/trees" -f 'tree[][path]=VERSION' -f 'tree[][mode]=100644' -f 'tree[][type]=blob' -f "tree[][content]=$v"$'\n' --jq .sha)"
  commit="$(gh api "repos/$REPO/git/commits" -f message="Newest version: $v" -f tree="$tree" --jq .sha)"
  gh api "repos/$REPO/git/refs" -f ref=refs/heads/latest-version -f sha="$commit" >/dev/null
fi
echo "VERSION is $v"
