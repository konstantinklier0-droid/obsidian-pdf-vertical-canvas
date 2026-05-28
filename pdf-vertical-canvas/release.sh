#!/usr/bin/env bash
#
# release.sh — publish a new release of PDF Vertical Canvas.
#
# Usage:
#   ./release.sh                 # use the version already in manifest.json
#   ./release.sh 1.0.8           # set manifest.json to 1.0.8, then release
#
# Requirements:
#   - git (repo already has a GitHub remote called "origin")
#   - GitHub CLI (gh) installed and authenticated:  gh auth login
#   - jq  (for editing JSON). Falls back to a sed hack if jq is missing.
#
set -euo pipefail

cd "$(dirname "$0")"

MANIFEST="manifest.json"
VERSIONS="versions.json"
REQUIRED_FILES=(main.js manifest.json styles.css)

# ---- 0. Sanity checks -------------------------------------------------------

command -v git >/dev/null || { echo "ERROR: git not found."; exit 1; }
command -v gh  >/dev/null || { echo "ERROR: GitHub CLI (gh) not found. Install it and run 'gh auth login'."; exit 1; }

if ! gh auth status >/dev/null 2>&1; then
  echo "ERROR: gh is not authenticated. Run: gh auth login"
  exit 1
fi

for f in "${REQUIRED_FILES[@]}"; do
  [[ -f "$f" ]] || { echo "ERROR: required file '$f' is missing."; exit 1; }
done

have_jq=1
command -v jq >/dev/null || have_jq=0

# ---- 1. Determine / set the version ----------------------------------------

read_manifest_version() {
  if [[ $have_jq -eq 1 ]]; then
    jq -r '.version' "$MANIFEST"
  else
    grep -o '"version"[[:space:]]*:[[:space:]]*"[^"]*"' "$MANIFEST" \
      | head -1 | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]*)".*/\1/'
  fi
}

read_min_app_version() {
  if [[ $have_jq -eq 1 ]]; then
    jq -r '.minAppVersion' "$MANIFEST"
  else
    grep -o '"minAppVersion"[[:space:]]*:[[:space:]]*"[^"]*"' "$MANIFEST" \
      | head -1 | sed -E 's/.*"minAppVersion"[[:space:]]*:[[:space:]]*"([^"]*)".*/\1/'
  fi
}

if [[ $# -ge 1 ]]; then
  NEW_VERSION="$1"
  echo "Setting manifest.json version to $NEW_VERSION ..."
  if [[ $have_jq -eq 1 ]]; then
    tmp=$(mktemp)
    jq --arg v "$NEW_VERSION" '.version = $v' "$MANIFEST" > "$tmp" && mv "$tmp" "$MANIFEST"
  else
    sed -i.bak -E "s/(\"version\"[[:space:]]*:[[:space:]]*\")[^\"]*(\")/\1${NEW_VERSION}\2/" "$MANIFEST"
    rm -f "${MANIFEST}.bak"
  fi
fi

VERSION="$(read_manifest_version)"
MIN_APP="$(read_min_app_version)"

if [[ -z "$VERSION" || "$VERSION" == "null" ]]; then
  echo "ERROR: could not read version from $MANIFEST."
  exit 1
fi

echo "Releasing version: $VERSION (min Obsidian: $MIN_APP)"

# ---- 2. Update versions.json -----------------------------------------------

echo "Updating $VERSIONS ..."
if [[ ! -f "$VERSIONS" ]]; then
  echo "{}" > "$VERSIONS"
fi
if [[ $have_jq -eq 1 ]]; then
  tmp=$(mktemp)
  jq --arg v "$VERSION" --arg m "$MIN_APP" '.[$v] = $m' "$VERSIONS" > "$tmp" && mv "$tmp" "$VERSIONS"
else
  # crude insert: only handles adding a new key, won't dedupe
  if ! grep -q "\"$VERSION\"" "$VERSIONS"; then
    sed -i.bak -E "s/\{/{\n  \"$VERSION\": \"$MIN_APP\",/" "$VERSIONS"
    rm -f "${VERSIONS}.bak"
  fi
fi

# ---- 3. Guard against an existing tag --------------------------------------

if git rev-parse "$VERSION" >/dev/null 2>&1; then
  echo "ERROR: git tag '$VERSION' already exists. Bump the version first."
  exit 1
fi
if gh release view "$VERSION" >/dev/null 2>&1; then
  echo "ERROR: a GitHub release '$VERSION' already exists."
  exit 1
fi

# ---- 4. Commit, tag, push ---------------------------------------------------

echo "Committing and tagging ..."
git add "${REQUIRED_FILES[@]}" "$VERSIONS" 2>/dev/null || git add -A
git commit -m "Release $VERSION" || echo "(nothing new to commit)"
git tag "$VERSION"
git push origin HEAD
git push origin "$VERSION"

# ---- 5. Create the GitHub release with assets ------------------------------

echo "Creating GitHub release $VERSION ..."
gh release create "$VERSION" \
  "${REQUIRED_FILES[@]}" \
  --title "$VERSION" \
  --notes "Release $VERSION"

echo ""
echo "Done. Release $VERSION published with main.js, manifest.json, styles.css."
echo "BRAT will pick it up on its next check (or hit 'Check for updates' in BRAT settings)."
