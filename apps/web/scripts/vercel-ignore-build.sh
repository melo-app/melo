#!/usr/bin/env bash
# Vercel 배포 판정(apps/web/vercel.json의 ignoreCommand, Vercel 설정 이름은 Ignored Build Step, #103).
# Vercel이 Root Directory(apps/web)에서 실행한다. exit 0이면 이번 배포를 건너뛰고(CANCELED), exit 1이면 빌드·배포한다.
# Vercel은 이 두 코드만 정의하므로 다른 코드로 끝나지 않게 한다(set -e를 쓰지 않는다).
#
# 규칙
# - production(main)이 아니면 건너뛴다. PR·브랜치 미리보기 배포는 하지 않는다.
#   이 웹은 앱 WebView 밖 브라우저에서 API가 APP_BRIDGE_UNAVAILABLE로 실패해서 미리보기로 확인할 수 있는 것이 적다.
# - main이면 마지막으로 성공한 배포(VERCEL_GIT_PREVIOUS_SHA)부터 이번 커밋까지 WATCH_PATHS가 바뀌었을 때만 빌드한다.
#   직전 커밋이 아니라 마지막 성공 배포와 비교해서, 웹 빌드가 실패한 뒤 웹과 무관한 머지가 와도 다시 빌드한다.
# - 같은 커밋을 다시 배포하면(대시보드 Redeploy, 예: Vercel 환경변수를 바꾼 뒤) 빌드한다. 사람이 직접 요청한 배포다.
# - 판단할 수 없으면 빌드한다. 배포가 빠지는 것보다 같은 웹을 한 번 더 배포하는 편이 안전하다.
#   - VERCEL_ENV가 없다: Vercel 설정 "Automatically Expose System Environment Variables"가 꺼져 있으면 생긴다.
#   - 마지막 성공 배포 커밋이 clone에 없다: Vercel은 최근 10개 커밋만 받는다(얕은 clone). 웹과 무관한 머지가
#     그보다 많이 쌓이면 같은 웹을 한 번 다시 배포한다.
# 테스트: apps/web/scripts/test-vercel-ignore-build.sh(`make web-deploy-test`, make check·CI에 포함).

# 웹 빌드에 들어가는 경로(저장소 루트 기준 git pathspec). 웹이 다른 workspace 패키지나 루트 파일을 빌드에 쓰게 되면
# 여기와 테스트에 더한다(apps/web/CLAUDE.md·루트 CLAUDE.md "X를 바꾸면 Y도").
WATCH_PATHS=(
  ':(top)apps/web'
  ':(top)packages/api-types'
  ':(top)package.json'
  ':(top)package-lock.json'
  ':(top,exclude,glob)**/*.md' # 문서만 바뀐 머지는 배포하지 않는다
)

skip() {
  echo "[vercel-ignore-build] 배포 건너뜀: $1"
  exit 0
}
build() {
  echo "[vercel-ignore-build] 배포 진행: $1"
  exit 1
}

env_name="${VERCEL_ENV:-}"
[[ -n "$env_name" ]] || build "VERCEL_ENV가 없어 판단할 수 없다"
[[ "$env_name" == production ]] || skip "production이 아니다(VERCEL_ENV=$env_name). 미리보기 배포는 하지 않는다"

previous="${VERCEL_GIT_PREVIOUS_SHA:-}"
[[ -n "$previous" ]] || build "마지막으로 성공한 배포가 없다(첫 배포)"
previous_commit=$(git rev-parse --verify --quiet "${previous}^{commit}") || build "마지막 성공 배포 커밋 ${previous}이 clone에 없다"
current_commit=$(git rev-parse --verify --quiet "${VERCEL_GIT_COMMIT_SHA:-HEAD}^{commit}") || build "이번 커밋 ${VERCEL_GIT_COMMIT_SHA:-HEAD}이 clone에 없다"
[[ "$previous_commit" != "$current_commit" ]] || build "같은 커밋을 다시 배포한다(Redeploy)"

range="${previous_commit:0:7}..${current_commit:0:7}"
changed=$(git diff --name-only "$previous_commit" "$current_commit" -- "${WATCH_PATHS[@]}") || build "git diff를 실행하지 못했다"
[[ -n "$changed" ]] || skip "$range 사이에 웹 관련 변경이 없다"
echo "[vercel-ignore-build] 바뀐 웹 관련 파일(최대 20개):"
printf '%s\n' "$changed" | head -n 20
build "$range 사이에 웹 관련 변경이 있다"
