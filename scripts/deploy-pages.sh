#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

usage() {
  cat <<'USAGE'
사용법: DEPLOY_REPO=<owner/repo 또는 git URL> npm run deploy

  DEPLOY_REPO       (필수) 정적 번들을 올릴 저장소. 대상 브랜치는 강제 푸시로 덮어씁니다.
  DEPLOY_BRANCH     (선택) 대상 브랜치. 기본 main
  DEPLOY_GIT_NAME   (선택) 배포 커밋 작성자. 기본 git config user.name
  DEPLOY_GIT_EMAIL  (선택) 배포 커밋 이메일. 기본 git config user.email

배포 커밋의 이름·이메일은 공개됩니다. 소스 저장소가 아닌 배포 전용 저장소를 지정하세요.
USAGE
}

DEPLOY_REPO="${DEPLOY_REPO:-}"
DEPLOY_BRANCH="${DEPLOY_BRANCH:-main}"
DEPLOY_GIT_NAME="${DEPLOY_GIT_NAME:-$(git config user.name || true)}"
DEPLOY_GIT_EMAIL="${DEPLOY_GIT_EMAIL:-$(git config user.email || true)}"

if [[ -z "$DEPLOY_REPO" ]]; then
  usage
  exit 1
fi
if [[ -z "$DEPLOY_GIT_NAME" || -z "$DEPLOY_GIT_EMAIL" ]]; then
  echo "DEPLOY_GIT_NAME / DEPLOY_GIT_EMAIL(또는 git config user.name/email)이 필요합니다." >&2
  exit 1
fi

if [[ "$DEPLOY_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  DEPLOY_URL="https://github.com/${DEPLOY_REPO}.git"
else
  DEPLOY_URL="$DEPLOY_REPO"
fi

echo "[1/4] Building static app bundle (dist-app)..."
npm run build:app

echo "[2/4] Stripping sourcemaps & adding .nojekyll / LICENSE / NOTICE..."
find dist-app -name "*.map" -delete
touch dist-app/.nojekyll
cp LICENSE NOTICE dist-app/

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

cp -R dist-app/. "$TMP_DIR"/

echo "[3/4] Preparing clean single-commit bundle..."
cd "$TMP_DIR"
git init -b "$DEPLOY_BRANCH" >/dev/null
git config user.name "$DEPLOY_GIT_NAME"
git config user.email "$DEPLOY_GIT_EMAIL"
git add -A
git commit -m "deploy: static chart app bundle" >/dev/null

echo "[4/4] Pushing bundle to ${DEPLOY_REPO} (${DEPLOY_BRANCH})..."
git push -f "$DEPLOY_URL" "$DEPLOY_BRANCH"

echo "Deployed!"
