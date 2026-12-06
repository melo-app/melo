#!/usr/bin/env bash
# 운영 EC2에서 실행되는 DB 마이그레이션 스크립트. 로컬 래퍼 prod-migrate.sh(make prod-migrate-*)가 ssh로 넘긴다:
#   ssh <호스트> bash -s -- show                          < apps/backend/deploy/migrate-ec2.sh
#   ssh <호스트> bash -s -- run <마지막 적용 예정 이름> <개수> < apps/backend/deploy/migrate-ec2.sh
#   ssh <호스트> bash -s -- revert <되돌릴 이름>           < apps/backend/deploy/migrate-ec2.sh
# stdin이 이 스크립트라 확인 입력은 받지 않는다. 확인은 래퍼가 로컬 터미널에서 받고, 이 스크립트는
# 넘겨받은 이름·개수가 실행 직전의 실제 상태와 같을 때만 실행한다(show 뒤에 배포 등으로 상태가 바뀌었으면 거부).
#
# 대상은 항상 current 릴리스의 컴파일된 JS다(#7 결정, 절차는 apps/backend/docs/deployment.md "DB 마이그레이션"):
#   cwd   current/apps/backend   typeorm.datasource.js의 dist/**/*.entity.js·dist/migrations/*.js가 cwd 기준이다
#   .env  shared/.env            datasource의 `import 'dotenv/config'`에 DOTENV_CONFIG_PATH로 위치를 알려 준다
#   CLI   릴리스의 node_modules/typeorm/cli.js(운영 의존성)
# 배포 스크립트와 같은 잠금(~/.melo-deploy.lock)을 잡아 배포와 겹치지 않는다.
# .env 값은 대상 확인용 DB_NAME·DB_HOST·DB_PORT만 출력한다.
# 아래 환경변수 기본값은 운영 서버 값이다(deploy-ec2.sh와 같은 이름). 다른 값은 테스트(test-migrate-ec2.sh)만 쓴다.
set -euo pipefail

BASE="${DEPLOY_BASE:-/home/ubuntu/melo-backend}"
LOCK_FILE="${DEPLOY_LOCK_FILE:-/home/ubuntu/.melo-deploy.lock}"
NODE_BIN_DIR="${DEPLOY_NODE_BIN_DIR:-/home/ubuntu/.nvm/versions/node/v20.20.1/bin}"

fail() { echo "마이그레이션 중단: $*" >&2; exit 1; }
usage='인자: show | run <마지막 적용 예정 이름> <개수> | revert <되돌릴 이름>'
name_re='^[A-Za-z0-9_]+$'

cmd="${1:-}"
case "$cmd" in
  show) [[ $# -eq 1 ]] || fail "$usage" ;;
  run) [[ $# -eq 3 && "$2" =~ $name_re && "$3" =~ ^[1-9][0-9]*$ ]] || fail "$usage" ;;
  revert) [[ $# -eq 2 && "$2" =~ $name_re ]] || fail "$usage" ;;
  *) fail "$usage" ;;
esac

export PATH="$NODE_BIN_DIR:$PATH"

# 배포와 겹치지 않게 같은 잠금을 잡는다. 스크립트가 끝날 때까지 유지된다.
exec 9>"$LOCK_FILE"
flock -n 9 || fail '배포나 다른 마이그레이션이 진행 중입니다(잠금을 잡지 못함)'

shared="$BASE/shared"
test -f "$shared/.env" || fail "$shared/.env가 없습니다"
[[ -L "$BASE/current" ]] || fail "$BASE/current 링크가 없습니다"
# 링크를 한 번만 풀어 두고 끝까지 같은 릴리스를 쓴다.
release="$(readlink -f "$BASE/current")"
app="$release/apps/backend"
datasource="dist/config/typeorm.datasource.js"
test -f "$app/$datasource" || fail "릴리스에 $datasource가 없습니다: $app"
cli=""
for c in "$app/node_modules/typeorm/cli.js" "$release/node_modules/typeorm/cli.js"; do
  if [[ -f "$c" ]]; then cli="$c"; break; fi
done
[[ -n "$cli" ]] || fail "릴리스에 typeorm CLI(node_modules/typeorm/cli.js)가 없습니다: $release"

# 셸에 DB_* 변수가 있으면 dotenv가 .env보다 그 값을 쓴다(override 없음). 항상 shared/.env만 쓰도록 지운다.
typeorm() {
  (cd "$app" && env -u DB_HOST -u DB_PORT -u DB_USERNAME -u DB_PASSWORD -u DB_NAME \
    DOTENV_CONFIG_PATH="$shared/.env" DOTENV_CONFIG_QUIET=true \
    node "$cli" -d "$datasource" "$@")
}

commit="(release.json 없음)"
if [[ -f "$release/release.json" ]]; then
  commit="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).commit)' "$release/release.json")"
fi
target="$(node -e '
  const env = require(require.resolve("dotenv", { paths: [process.argv[1]] })).parse(require("fs").readFileSync(process.argv[2]));
  console.log(`${env.DB_NAME || "(DB_NAME 없음)"} @ ${env.DB_HOST || "(DB_HOST 없음)"}:${env.DB_PORT || 3306}`);
' "$app" "$shared/.env")"

# migration:show 출력(typeorm 0.3): 적용됨 `[X] <id> <이름>`, 미적용 `[ ] <이름>`. 종료 코드는 적용 여부와 무관하게 0이다.
# 이 형식은 prod-migrate.sh도 읽는다. 바꾸면 양쪽을 같이 고친다.
show_out=""
pending=()
applied_count=0
last_applied=""
load_state() {
  show_out="$(typeorm migration:show 2>&1)" || { printf '%s\n' "$show_out" >&2; fail 'migration:show가 실패했습니다'; }
  mapfile -t pending < <(sed -nE 's/^\[ \] ([A-Za-z0-9_]+)$/\1/p' <<<"$show_out")
  applied_count="$(grep -cE '^\[X\] [0-9]+ [A-Za-z0-9_]+$' <<<"$show_out" || true)"
  # revert는 id(적용 순서)가 가장 큰 것을 되돌린다. 화면 순서(타임스탬프)와 다를 수 있어 id로 고른다.
  last_applied="$(sed -nE 's/^\[X\] ([0-9]+) ([A-Za-z0-9_]+)$/\1 \2/p' <<<"$show_out" | sort -n | tail -1 | cut -d' ' -f2)"
  if [[ "$applied_count" -eq 0 && "${#pending[@]}" -eq 0 ]]; then
    printf '%s\n' "$show_out" >&2
    fail 'migration:show 결과에서 마이그레이션 목록을 찾지 못했습니다'
  fi
}
summary() {
  echo "적용됨 ${applied_count}개(마지막 ${last_applied:-없음}), 미적용 ${#pending[@]}개"
}

echo "릴리스: $release (commit $commit)"
echo "대상 DB: $target"
load_state

case "$cmd" in
  show)
    printf '%s\n' "$show_out"
    summary
    ;;
  run)
    n="${#pending[@]}"
    [[ "$n" -gt 0 ]] || fail '적용할 마이그레이션이 없습니다'
    [[ "$n" -eq "$3" && "${pending[n - 1]}" == "$2" ]] ||
      fail "확인한 뒤 상태가 바뀌었습니다(확인: ${3}개·마지막 $2 / 지금: ${n}개·마지막 ${pending[n - 1]}). 다시 확인하세요"
    echo "==> migration:run (${n}개)"
    printf '  %s\n' "${pending[@]}"
    rc=0
    typeorm migration:run || rc=$?
    load_state
    echo "==> 실행 뒤"
    summary
    [[ "$rc" -eq 0 ]] || fail "migration:run이 실패했습니다(종료 코드 $rc). 위 로그와 실행 뒤 상태를 확인하세요"
    [[ "${#pending[@]}" -eq 0 ]] || fail '실행 뒤에도 미적용 마이그레이션이 남았습니다'
    echo '마이그레이션 적용 완료'
    ;;
  revert)
    [[ -n "$last_applied" ]] || fail '되돌릴 마이그레이션이 없습니다'
    [[ "$last_applied" == "$2" ]] ||
      fail "확인한 뒤 상태가 바뀌었습니다(확인: $2 / 지금 마지막 적용: $last_applied). 다시 확인하세요"
    echo "==> migration:revert ($last_applied)"
    rc=0
    typeorm migration:revert || rc=$?
    load_state
    echo "==> 실행 뒤"
    summary
    [[ "$rc" -eq 0 ]] || fail "migration:revert가 실패했습니다(종료 코드 $rc). 위 로그와 실행 뒤 상태를 확인하세요"
    [[ "$last_applied" != "$2" ]] || fail "실행 뒤에도 $2가 적용된 상태입니다"
    echo "되돌리기 완료: $2"
    ;;
esac
