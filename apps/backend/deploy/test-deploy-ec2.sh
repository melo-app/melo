#!/usr/bin/env bash
# deploy-ec2.sh 테스트(`make backend-deploy-test`, make check·CI에 포함). 운영 서버에 접속하지 않는다.
# 임시 폴더를 서버 폴더처럼 만들고 가짜 pm2·curl·date를 PATH 맨 앞에 둔다(DEPLOY_NODE_BIN_DIR).
#   가짜 pm2: jlist는 FAKE_PM2_EXEC·FAKE_PM2_CWD를 돌려주고, restart·save는 기록만 한다.
#   가짜 curl: current 릴리스에 UNHEALTHY 파일이 있으면 실패한다(health check 실패 흉내).
#   가짜 date: FAKE_RELEASE_TIME이 있을 때만 릴리스 폴더 이름의 시각을 고정하고, 나머지는 실제 date를 부른다.
# 실제 flock·tar·node를 쓴다.
set -uo pipefail

# deploy-ec2.sh는 운영 서버(Ubuntu)용이라 flock(util-linux)과 GNU coreutils(mv -T, head -n -N)를 쓴다.
# macOS처럼 없는 곳에서는 건너뛰고, CI(Linux, CI=true)에서는 반드시 돈다.
if ! command -v flock > /dev/null 2>&1 || ! mv --version > /dev/null 2>&1; then
  if [[ "${CI:-}" == true ]]; then echo 'CI에 flock·GNU coreutils가 없습니다' >&2; exit 1; fi
  echo '건너뜀: flock·GNU coreutils가 없습니다(Linux·CI에서 돈다)'
  exit 0
fi

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/deploy-ec2.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

base="$work/melo-backend"
stub="$work/bin"
log="$work/pm2.log"
mkdir -p "$base/shared" "$stub" "$work/artifacts"
echo 'PORT=13999' > "$base/shared/.env"

cat > "$stub/pm2" <<'EOF'
#!/usr/bin/env bash
# 잠금 fd 9를 물려받으면(데몬이 잠금을 쥐게 되는 상황) 실패한다.
if [[ -e "/proc/$$/fd/9" ]]; then echo "fd9-leak $1" >> "$FAKE_LOG"; exit 3; fi
case "$1" in
  jlist)
    echo 'pm2 경고 줄(무시돼야 함)'
    printf '[{"name":"main","pm2_env":{"pm_exec_path":"%s","pm_cwd":"%s"}}]\n' "$FAKE_PM2_EXEC" "$FAKE_PM2_CWD" ;;
  restart) echo "restart $2 $(readlink "$FAKE_CURRENT")" >> "$FAKE_LOG" ;;
  save) echo save >> "$FAKE_LOG"; [[ -z "${FAKE_PM2_SAVE_FAIL:-}" ]] ;;
  *) exit 2 ;;
esac
EOF
cat > "$stub/curl" <<'EOF'
#!/usr/bin/env bash
[[ "${*: -1}" == "http://127.0.0.1:13999/health" ]] || exit 7
[[ ! -e "$FAKE_CURRENT/apps/backend/dist/UNHEALTHY" ]] || exit 22
printf ok
EOF
# 가짜 date: FAKE_RELEASE_TIME이 있고 릴리스 폴더 이름을 만드는 호출(date -u +%Y%m%dT%H%M%SZ)이면 그 값을,
# 아니면 실제 date를 그대로 부른다. 배포 스크립트는 고치지 않는다.
# 인자는 deploy-ec2.sh의 릴리스 이름(new=...) 줄과 같아야 한다. 형식이 바뀌어 맞지 않으면 stderr에 남겨
# 실패 출력에서 원인을 볼 수 있게 한다.
cat > "$stub/date" <<'EOF'
#!/usr/bin/env bash
if [[ -n "${FAKE_RELEASE_TIME:-}" ]]; then
  if [[ "$*" == '-u +%Y%m%dT%H%M%SZ' ]]; then echo "$FAKE_RELEASE_TIME"; exit 0; fi
  echo "가짜 date: FAKE_RELEASE_TIME이 있지만 인자($*)가 릴리스 이름 형식과 달라 실제 date를 부릅니다" >&2
fi
exec "$REAL_DATE" "$@"
EOF
chmod +x "$stub/pm2" "$stub/curl" "$stub/date"

export DEPLOY_BASE="$base" DEPLOY_LOCK_FILE="$work/deploy.lock" DEPLOY_NODE_BIN_DIR="$stub"
export DEPLOY_ARTIFACT_DIR="$work/artifacts" DEPLOY_HEALTH_ATTEMPTS=2 DEPLOY_HEALTH_INTERVAL=0
export FAKE_LOG="$log" FAKE_CURRENT="$base/current" REAL_DATE="$(command -v date)"
export FAKE_PM2_EXEC="$base/current/apps/backend/dist/main.js" FAKE_PM2_CWD="$base/shared"

sha() { printf "$1%.0s" {1..40}; }

# make_artifact <커밋> [unhealthy] [arch]: pack-release.sh와 같은 구조의 작은 tar를 만든다.
make_artifact() {
  local commit="$1" mark="${2:-}" arch="${3:-}" dir="$work/build-$1"
  mkdir -p "$dir/apps/backend/dist" "$dir/apps/backend/node_modules/dotenv"
  echo '// fake' > "$dir/apps/backend/dist/main.js"
  [[ "$mark" == unhealthy ]] && touch "$dir/apps/backend/dist/UNHEALTHY"
  echo '{"name":"menu-ranker"}' > "$dir/apps/backend/package.json"
  echo '{"name":"dotenv","main":"index.js"}' > "$dir/apps/backend/node_modules/dotenv/package.json"
  # 실제 dotenv처럼 cwd의 .env에서 PORT만 읽는다.
  echo 'module.exports={config(){const m=require("fs").readFileSync(".env","utf8").match(/^PORT=(.*)$/m);if(m)process.env.PORT=m[1];}};' \
    > "$dir/apps/backend/node_modules/dotenv/index.js"
  node -e 'console.log(JSON.stringify({commit:process.argv[1],node:process.version,platform:process.platform,arch:process.argv[2]||process.arch}))' \
    "$commit" "$arch" > "$dir/release.json"
  tar -czf "$work/artifacts/melo-backend-$commit.tar.gz" -C "$dir" release.json apps
}

deploy() { bash "$script" "$@" > "$work/out" 2>&1; }

failures=0
check() { # check <설명> <조건 명령...>
  local desc="$1"; shift
  if "$@"; then echo "ok   $desc"; else echo "FAIL $desc"; sed 's/^/     | /' "$work/out"; failures=$((failures + 1)); fi
}
current_has() { [[ "$(readlink "$base/current")" == "$base/releases/"*"-${1:0:7}" ]]; }
release_count() { [[ "$(ls -1 "$base/releases" 2>/dev/null | wc -l)" -eq "$1" ]]; }

c1="$(sha 1)"; c2="$(sha 2)"; c3="$(sha 3)"; c4="$(sha 4)"; c5="$(sha 5)"; c6="$(sha 6)"

# ---- 인자·준비 상태 ----
make_artifact "$c1"
check '인자가 하나면 실패' bash -c '! bash "$0" "$1" > /dev/null 2>&1' "$script" "$c1"
check '커밋 SHA 형식이 아니면 실패' bash -c '! bash "$0" abc "$1/melo-backend-abc.tar.gz" > /dev/null 2>&1' "$script" "$work/artifacts"
check 'tar 경로가 커밋과 다르면 실패' bash -c '! bash "$0" "$1" "$2/melo-backend-$3.tar.gz" > /dev/null 2>&1' "$script" "$c1" "$work/artifacts" "$c2"
mv "$base/shared/.env" "$work/env.bak"
deploy "$c1" "$work/artifacts/melo-backend-$c1.tar.gz"; rc=$?
check 'shared/.env가 없으면 실패' test "$rc" -ne 0
mv "$work/env.bak" "$base/shared/.env"

FAKE_PM2_EXEC=/home/ubuntu/menu-ranker/dist/main.js deploy "$c1" "$work/artifacts/melo-backend-$c1.tar.gz"; rc=$?
check 'pm2 실행 파일이 current가 아니면 실패' test "$rc" -ne 0
check '  └ 메시지에 실제 경로를 보여 줌' grep -q '/home/ubuntu/menu-ranker/dist/main.js' "$work/out"
check '  └ 릴리스를 만들지 않음' release_count 0
FAKE_PM2_CWD=/home/ubuntu/menu-ranker deploy "$c1" "$work/artifacts/melo-backend-$c1.tar.gz"; rc=$?
check 'pm2 cwd가 shared가 아니면 실패' test "$rc" -ne 0

exec 8>"$work/deploy.lock"; flock -n 8
deploy "$c1" "$work/artifacts/melo-backend-$c1.tar.gz"; rc=$?
check '다른 배포가 잠금을 잡고 있으면 실패' test "$rc" -ne 0
check '  └ 잠금 메시지' grep -q '다른 배포가 진행 중' "$work/out"
exec 8>&-

# ---- 첫 배포 성공 ----
: > "$log"
deploy "$c1" "$work/artifacts/melo-backend-$c1.tar.gz"; rc=$?
check '첫 배포 성공' test "$rc" -eq 0
check '  └ current가 새 릴리스' current_has "$c1"
check '  └ pm2 restart 후 save' grep -qx 'save' "$log"
check '  └ 성공하면 tar 삭제' test ! -e "$work/artifacts/melo-backend-$c1.tar.gz"
check '  └ pm2에 잠금 fd를 넘기지 않음' bash -c '! grep -q fd9-leak "$0"' "$log"

# ---- 같은 이름의 릴리스 폴더가 이미 있으면 중단하고, 그 폴더는 지우지 않음 ----
# 릴리스 폴더 이름의 시각을 FAKE_RELEASE_TIME으로 고정한다(가짜 date). 실제 시각에 맞춰 폴더를 미리 만들면
# 배포 스크립트가 이름을 정하기까지 걸리는 시간에 따라 빗나간다.
make_artifact "$c2"
fixed_time=20260101T000000Z
mkdir -p "$base/releases/$fixed_time-${c2:0:7}" && touch "$base/releases/$fixed_time-${c2:0:7}/keep"
FAKE_RELEASE_TIME="$fixed_time" deploy "$c2" "$work/artifacts/melo-backend-$c2.tar.gz"; rc=$?
check '릴리스 폴더가 이미 있으면 실패' test "$rc" -ne 0
check '  └ 메시지에 그 폴더를 보여 줌' grep -q "릴리스 폴더가 이미 있습니다: $base/releases/$fixed_time-${c2:0:7}" "$work/out"
check '  └ 이미 있던 폴더는 남김' test -e "$base/releases/$fixed_time-${c2:0:7}/keep"
check '  └ current는 그대로' current_has "$c1"
rm -rf "$base/releases/$fixed_time-${c2:0:7}"

# ---- 아키텍처가 다르면 링크를 바꾸기 전에 중단 ----
make_artifact "$c2" '' not-this-arch
deploy "$c2" "$work/artifacts/melo-backend-$c2.tar.gz"; rc=$?
check 'release.json 아키텍처가 다르면 실패' test "$rc" -ne 0
check '  └ current는 그대로' current_has "$c1"
check '  └ 풀던 릴리스는 지움' release_count 1

# ---- 두 번째 배포 성공 → 세 번째는 health 실패로 되돌림 ----
sleep 1; make_artifact "$c3"
deploy "$c3" "$work/artifacts/melo-backend-$c3.tar.gz"; rc=$?
check '두 번째 배포 성공' test "$rc" -eq 0
sleep 1; make_artifact "$c4" unhealthy
: > "$log"
deploy "$c4" "$work/artifacts/melo-backend-$c4.tar.gz"; rc=$?
check 'health 실패면 배포 실패' test "$rc" -ne 0
check '  └ current를 이전 릴리스로 되돌림' current_has "$c3"
check '  └ 새 릴리스로 재시작 → 이전 릴리스로 재시작' bash -c 'grep -c "^restart main" "$0" | grep -qx 2 && tail -1 "$0" | grep -q "${1:0:7}$"' "$log" "$c3"
check '  └ 실패하면 pm2 save 안 함' bash -c '! grep -qx save "$0"' "$log"
check '  └ 메시지에 되돌림 표시' grep -q '이전 릴리스로 되돌림' "$work/out"

# ---- 오래된 릴리스 정리(최근 3개, 현재·이전은 남김) ----
sleep 1; make_artifact "$c5"
deploy "$c5" "$work/artifacts/melo-backend-$c5.tar.gz"
sleep 1; make_artifact "$c6"
FAKE_PM2_SAVE_FAIL=1 deploy "$c6" "$work/artifacts/melo-backend-$c6.tar.gz"; rc=$?
check '다섯 번째 배포 성공(pm2 save가 실패해도 성공으로 끝남)' test "$rc" -eq 0
check '  └ pm2 save 실패 경고' grep -q '경고: pm2 save 실패' "$work/out"
check '  └ 릴리스는 3개만 남음' release_count 3
check '  └ 이전 릴리스(c5)는 남음' bash -c 'ls "$0" | grep -q -- "-${1:0:7}$"' "$base/releases" "$c5"
check '  └ 가장 오래된 c1은 지움' bash -c '! ls "$0" | grep -q -- "-${1:0:7}$"' "$base/releases" "$c1"

if [[ "$failures" -gt 0 ]]; then echo "deploy-ec2.sh 테스트 실패 $failures건"; exit 1; fi
echo 'deploy-ec2.sh 테스트 통과'
