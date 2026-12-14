#!/usr/bin/env bash
# vercel-ignore-build.sh 테스트(`make web-deploy-test`, make check·CI에 포함, #103). Vercel에 접속하지 않는다.
# 임시 git 저장소에 이 저장소와 같은 경로를 만들고, Vercel 환경변수를 바꿔 가며 exit 코드(0 건너뜀, 1 빌드)와
# 판정 이유(로그)를 확인한다. 빌드 쪽은 "판단할 수 없어 빌드"와 "변경이 있어 빌드"가 섞이지 않게 이유까지 본다.
set -uo pipefail

# git hook 등에서 돌 때 이 변수들이 있으면 임시 저장소 대신 실제 저장소를 건드린다.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_COMMON_DIR

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/vercel-ignore-build.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

g() { git -C "$work" -c commit.gpgsign=false "$@"; }
g init -q -b main
g config user.email test@example.com
g config user.name test

# commit <메시지> <파일>...: 파일마다 줄을 하나 더해 커밋하고 SHA를 출력한다.
commit() {
  local msg="$1" f
  shift
  for f in "$@"; do
    mkdir -p "$work/$(dirname "$f")"
    echo "$msg" >> "$work/$f"
  done
  g add -A && g commit -q --no-verify -m "$msg" && g rev-parse HEAD
}

failures=0
# expect <기대 exit 코드> <기대 로그 조각> <설명> <VERCEL_ENV> <VERCEL_GIT_PREVIOUS_SHA> <VERCEL_GIT_COMMIT_SHA>
# Vercel처럼 Root Directory(apps/web)에서 실행한다.
expect() {
  local want="$1" reason="$2" name="$3" out got
  out=$(cd "$work/apps/web" && VERCEL_ENV="$4" VERCEL_GIT_PREVIOUS_SHA="$5" VERCEL_GIT_COMMIT_SHA="$6" bash "$script" 2>&1)
  got=$?
  if [[ "$got" == "$want" && "$out" == *"$reason"* ]]; then
    echo "ok   $name"
  else
    echo "FAIL $name: exit $got(기대 $want), 로그에 '$reason' 기대"
    echo "$out" | sed 's/^/     /'
    failures=$((failures + 1))
  fi
}
SKIP_SAME='웹 관련 변경이 없다'
BUILD_CHANGED='웹 관련 변경이 있다'

base=$(commit base apps/web/src/main.tsx apps/web/README.md apps/web/CLAUDE.md apps/backend/src/main.ts apps/mobile/app.config.ts \
  packages/api-types/src/index.ts package.json package-lock.json .nvmrc docs/a.md CLAUDE.md Makefile)

backend=$(commit backend apps/backend/src/main.ts apps/mobile/app.config.ts Makefile .nvmrc)
expect 0 "$SKIP_SAME" "백엔드·앱·Makefile·.nvmrc만 바뀐 main 머지는 건너뜀" production "$base" "$backend"

docs=$(commit docs apps/web/README.md apps/web/CLAUDE.md docs/a.md CLAUDE.md)
expect 0 "$SKIP_SAME" "문서만 바뀐 머지는 apps/web 안의 .md라도 건너뜀" production "$backend" "$docs"

web=$(commit web apps/web/src/main.tsx)
expect 1 "$BUILD_CHANGED" "웹 소스가 바뀌면 빌드" production "$docs" "$web"
expect 0 "미리보기 배포는 하지 않는다" "미리보기(production이 아님)는 웹이 바뀌어도 건너뜀" preview "$docs" "$web"
expect 1 "VERCEL_ENV가 없어" "VERCEL_ENV가 없으면 판단할 수 없어 빌드" "" "$docs" "$web"

after_web=$(commit backend2 apps/backend/src/main.ts)
expect 1 "$BUILD_CHANGED" "마지막 성공 배포 뒤 웹 변경이 남아 있으면 웹과 무관한 머지라도 빌드" production "$docs" "$after_web"

api=$(commit api packages/api-types/src/index.ts)
expect 1 "$BUILD_CHANGED" "API 타입 패키지가 바뀌면 빌드" production "$after_web" "$api"
lock=$(commit lock package-lock.json)
expect 1 "$BUILD_CHANGED" "루트 package-lock.json이 바뀌면 빌드" production "$api" "$lock"
pkg=$(commit pkg package.json)
expect 1 "$BUILD_CHANGED" "루트 package.json이 바뀌면 빌드" production "$lock" "$pkg"

expect 1 "같은 커밋을 다시 배포한다" "같은 커밋 재배포(Redeploy)는 빌드" production "$pkg" "$pkg"
expect 1 "첫 배포" "마지막 성공 배포가 없으면(첫 배포) 빌드" production "" "$pkg"
expect 1 "clone에 없다" "마지막 성공 배포 커밋이 clone에 없으면(옛 저장소 커밋·얕은 clone) 빌드" production "0123456789abcdef0123456789abcdef01234567" "$pkg"
commit tail apps/backend/src/main.ts > /dev/null
expect 0 "$SKIP_SAME" "이번 커밋 SHA가 비어 있으면 HEAD(웹과 무관한 커밋)와 비교" production "$pkg" ""

# 실제 vercel.json이 이 스크립트를 부르는지 확인한다(파일 이름·경로가 바뀌어 판정이 빠지지 않게).
command=$(node -e 'process.stdout.write(require(process.argv[1]).ignoreCommand ?? "")' "$here/../vercel.json")
if [[ "$command" == "bash scripts/$(basename "$script")" && -f "$script" ]]; then
  echo "ok   apps/web/vercel.json의 ignoreCommand가 판정 스크립트를 부름"
else
  echo "FAIL apps/web/vercel.json의 ignoreCommand가 'bash scripts/$(basename "$script")'가 아님(받은 값: '$command')"
  failures=$((failures + 1))
fi

if [[ "$failures" -gt 0 ]]; then
  echo "실패 ${failures}건" >&2
  exit 1
fi
echo "모두 통과"
