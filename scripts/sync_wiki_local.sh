#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
  echo 'Usage: bash scripts/sync_wiki_local.sh [--dry-run]'
}

case "${1:-}" in
  '') dry_run=0 ;;
  --dry-run) dry_run=1 ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac
if (( $# > 1 )); then
  usage >&2
  exit 2
fi

remote_url="$(git -C "$ROOT" remote get-url --push gitea 2>/dev/null || git -C "$ROOT" remote get-url --push origin 2>/dev/null || true)"
default_origin=https://git.cellnucle.us
if [[ "$remote_url" =~ ^(https://git\.cellnucle\.us|http://ddns\.cellnucle\.us:3333)/ ]]; then
  default_origin="${BASH_REMATCH[1]}"
fi
gitea_url="${CAGELEDGER_GITEA_URL:-$default_origin}"
gitea_url="${gitea_url%/}"
repository="${CAGELEDGER_GITEA_REPOSITORY:-hugo/cageledger}"
if [[ ! "$gitea_url" =~ ^https?://[a-zA-Z0-9.-]+(:[0-9]+)?$ || ! "$repository" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*/[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]]; then
  echo 'Configure an HTTP(S) Gitea origin and an owner/repository path.' >&2
  exit 1
fi

wiki_git() (
  set +x
  local auth="${CAGELEDGER_GITEA_AUTHORIZATION:-}"
  if [[ -z "$auth" && "$gitea_url" == https://* && -n "${CAGELEDGER_GITEA_TOKEN:-}" ]]; then
    auth="token ${CAGELEDGER_GITEA_TOKEN}"
  fi
  if [[ -n "$auth" ]]; then
    local count="${GIT_CONFIG_COUNT:-0}"
    if [[ ! "$count" =~ ^(0|[1-9][0-9]*)$ || "$auth" == *$'\n'* || "$auth" == *$'\r'* ]]; then
      echo 'Invalid Git config count or Gitea authorization.' >&2
      exit 1
    fi
    export "GIT_CONFIG_KEY_${count}=http.${gitea_url}/.extraHeader"
    export "GIT_CONFIG_VALUE_${count}=Authorization: ${auth}"
    export "GIT_CONFIG_KEY_$((count + 1))=http.${gitea_url}/.followRedirects"
    export "GIT_CONFIG_VALUE_$((count + 1))=false"
    export GIT_CONFIG_COUNT=$((count + 2))
  fi
  export GIT_TRACE_REDACT=1 GIT_TERMINAL_PROMPT=0
  git "$@"
)

workspace="$(mktemp -d)"
trap 'rm -rf "$workspace"' EXIT
target="$workspace/wiki"
wiki_url="${gitea_url}/${repository}.wiki.git"
documentation_url="${CAGELEDGER_DOCUMENTATION_URL:-https://cl.cellnucle.us/docs/}"

if ! wiki_git clone --depth 1 "$wiki_url" "$target"; then
  echo 'Unable to clone the Gitea Wiki. Check access and whether Git-backed Wiki is enabled.' >&2
  exit 1
fi
branch="$(git -C "$target" symbolic-ref --short HEAD)"
node "$ROOT/scripts/render_wiki_links.mjs" "$target" "$documentation_url" "${gitea_url}/${repository}"
git -C "$target" add -A

if git -C "$target" diff --cached --quiet; then
  echo 'Gitea Wiki links are up to date.'
  exit 0
fi
git -C "$target" diff --cached --stat
if (( dry_run )); then
  exit 0
fi

git -C "$target" -c user.name=cageledger-release -c user.email=release@cellnucle.us \
  -c commit.gpgsign=false commit --no-gpg-sign -m "docs: sync Wiki links from $(git -C "$ROOT" rev-parse --short HEAD)"
wiki_git -C "$target" push --no-follow-tags origin "HEAD:refs/heads/${branch}"
remote_head="$(wiki_git -C "$target" ls-remote --exit-code origin "refs/heads/${branch}" | cut -f1)"
if [[ "$remote_head" != "$(git -C "$target" rev-parse HEAD)" ]]; then
  echo 'Gitea Wiki branch does not match the pushed commit.' >&2
  exit 1
fi
echo "Verified Gitea Wiki at ${gitea_url}/${repository}/wiki"
