#!/usr/bin/env bash
# migrate-ec2.sh·prod-migrate.sh 테스트(`make backend-migrate-test`, make check·CI에 포함). 운영 서버·DB에 접속하지 않는다.
# 임시 폴더를 서버 폴더(releases/<릴리스>, current 링크, shared/.env)처럼 만든다.
#   dotenv: 백엔드에 설치된 실제 패키지를 가짜 릴리스에 복사한다(DOTENV_CONFIG_PATH로 shared/.env를 읽는지 확인).
#   typeorm CLI: 가짜 cli.js. cwd의 dist/config/typeorm.datasource.js를 불러 DB_NAME을 확인하고,
#                마이그레이션 폴더(DB_TYPE이 postgres면 dist/migrations-postgres, 아니면 dist/migrations)의
#                파일 목록과 상태 파일(FAKE_DB)로 show·run·revert를 흉내 낸다.
#   ssh: 가짜. 호스트를 기록하고 나머지(bash -s -- ...)를 로컬에서 실행한다.
# 실제 MySQL 검증은 PR #21 본문의 수동 절차로 한다.
set -uo pipefail

# migrate-ec2.sh는 운영 서버(Ubuntu)용이라 flock과 GNU coreutils(env -u, readlink -f)를 쓴다.
if ! command -v flock > /dev/null 2>&1 || ! mv --version > /dev/null 2>&1; then
  if [[ "${CI:-}" == true ]]; then echo 'CI에 flock·GNU coreutils가 없습니다' >&2; exit 1; fi
  echo '건너뜀: flock·GNU coreutils가 없습니다(Linux·CI에서 돈다)'
  exit 0
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
server="$here/migrate-ec2.sh"
wrapper="$here/prod-migrate.sh"
dotenv_dir="$(node -p 'require("path").dirname(require.resolve("dotenv/package.json", { paths: [process.argv[1]] }))' "$here/.." 2>/dev/null)" ||
  { echo 'dotenv를 찾지 못했습니다. make install을 먼저 실행하세요' >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
base="$work/melo-backend"
stub="$work/bin"
mkdir -p "$base/shared" "$base/releases" "$stub"
cat > "$base/shared/.env" <<'EOF'
DB_HOST=127.0.0.1
DB_PORT=3307
DB_USERNAME=fake_user
DB_PASSWORD=fake-secret-pw
DB_NAME=fake_db
EOF

cat > "$stub/ssh" <<'EOF'
#!/usr/bin/env bash
echo "$1" >> "$FAKE_SSH_LOG"
shift
exec "$@"
EOF
chmod +x "$stub/ssh"

# make_release <이름> <cli 위치: app|root> <마이그레이션 클래스 이름...>
# PG_MIGRATIONS(공백 구분)를 주면 dist/migrations-postgres도 만든다(#80).
make_release() {
  local name="$1" where="$2" r="$base/releases/$1"; shift 2
  local app="$r/apps/backend" clidir
  mkdir -p "$app/dist/config" "$app/dist/migrations" "$app/node_modules"
  cp -r "$dotenv_dir" "$app/node_modules/dotenv"
  # 실제 typeorm.datasource.ts처럼 dotenv/config를 부르고 cwd 기준 경로를 쓴다. 폴더는 DB_TYPE이 고른다(src/config/db-type.ts).
  cat > "$app/dist/config/typeorm.datasource.js" <<'EOF'
require('dotenv/config');
const dir = process.env.DB_TYPE === 'postgres' ? 'dist/migrations-postgres' : 'dist/migrations';
module.exports = { database: process.env.DB_NAME, password: process.env.DB_PASSWORD, migrationsDir: dir };
EOF
  local m
  for m in "$@"; do echo "// $m" > "$app/dist/migrations/$m.js"; done
  if [[ -n "${PG_MIGRATIONS:-}" ]]; then
    mkdir -p "$app/dist/migrations-postgres"
    for m in $PG_MIGRATIONS; do echo "// $m" > "$app/dist/migrations-postgres/$m.js"; done
  fi
  if [[ "$where" == root ]]; then clidir="$r/node_modules/typeorm"; else clidir="$app/node_modules/typeorm"; fi
  mkdir -p "$clidir"
  cat > "$clidir/cli.js" <<'EOF'
const fs = require('fs');
const path = require('path');
const [, , flag, ds, cmd] = process.argv;
fs.appendFileSync(process.env.FAKE_LOG, `${cmd} cwd=${process.cwd()}\n`);
if (flag !== '-d' || ds !== 'dist/config/typeorm.datasource.js') { console.error('bad args'); process.exit(2); }
const opts = require(path.resolve(process.cwd(), ds));
if (opts.database !== 'fake_db') { console.error(`wrong DB_NAME: ${opts.database}`); process.exit(9); }
if (process.env.FAKE_FAIL === cmd) { console.error(`Error during ${cmd}: fake failure`); process.exit(1); }
// stdin을 끝까지 읽는다(ssh bash -s로 받은 남은 스크립트를 자식이 먹는 상황 흉내).
if (process.env.FAKE_EAT_STDIN) fs.readFileSync(0);
// run 뒤 DB 연결이 끊긴 상황: run이 표시 파일을 만들고, 그 뒤 show는 실패한다.
if (cmd === 'migration:show' && process.env.FAKE_BROKEN && fs.existsSync(process.env.FAKE_BROKEN)) { console.error('Error: connection lost'); process.exit(1); }
if (cmd === 'migration:run' && process.env.FAKE_BROKEN) fs.writeFileSync(process.env.FAKE_BROKEN, '');
const all = fs.readdirSync(opts.migrationsDir).map((f) => f.replace(/\.js$/, '')).sort((a, b) => a.match(/\d+$/)[0] - b.match(/\d+$/)[0]);
const db = fs.existsSync(process.env.FAKE_DB) ? JSON.parse(fs.readFileSync(process.env.FAKE_DB, 'utf8')) : [];
const save = () => fs.writeFileSync(process.env.FAKE_DB, JSON.stringify(db));
if (cmd === 'migration:show') {
  for (const name of all) {
    const row = db.find((x) => x.name === name);
    console.log(row ? `[X] ${row.id} ${name}` : `[ ] ${name}`);
  }
} else if (cmd === 'migration:run') {
  for (const name of all) if (!db.find((x) => x.name === name)) { console.log(`query: -- ${name}`); db.push({ id: Math.max(0, ...db.map((x) => x.id)) + 1, name }); }
  save();
} else if (cmd === 'migration:revert') {
  db.sort((a, b) => a.id - b.id);
  const last = db.pop();
  console.log(`Migration ${last.name} has been reverted successfully.`);
  save();
} else process.exit(2);
EOF
  echo "{\"commit\":\"$(printf 'a%.0s' {1..40})\"}" > "$r/release.json"
}
point_current() { ln -sfn "$base/releases/$1" "$base/current"; }

export DEPLOY_BASE="$base" DEPLOY_LOCK_FILE="$work/deploy.lock" DEPLOY_NODE_BIN_DIR="$(dirname "$(command -v node)")"
export FAKE_LOG="$work/typeorm.log" FAKE_DB="$work/db.json" FAKE_SSH_LOG="$work/ssh.log"
export PROD_MIGRATE_SSH="$stub/ssh" PROD_SSH_HOST=test-host

srv() { bash "$server" "$@" > "$work/out" 2>&1; }
wrap() { local input="$1"; shift; printf '%s\n' "$input" | bash "$wrapper" "$@" > "$work/out" 2>&1; }
set_db() { echo "$1" > "$FAKE_DB"; }
applied() { node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).map((x) => x.name).join(","))' "$FAKE_DB"; }

failures=0
check() { # check <설명> <조건 명령...>
  local desc="$1"; shift
  if "$@"; then echo "ok   $desc"; else echo "FAIL $desc"; sed 's/^/     | /' "$work/out"; failures=$((failures + 1)); fi
}
out_has() { grep -qF -- "$1" "$work/out"; }
out_lacks() { ! grep -qF -- "$1" "$work/out"; }
ran() { grep -q "^$1 " "$FAKE_LOG"; }
not_ran() { ! grep -q "^$1 " "$FAKE_LOG" 2>/dev/null; }
applied_is() { [[ "$(applied)" == "$1" ]]; }

M1=Init1700000000001 M2=AddFoo1700000000002 M3=AddBar1700000000003
make_release r1 app "$M1" "$M2" "$M3"
point_current r1
set_db "[{\"id\":1,\"name\":\"$M1\"}]"

# ---- 인자 ----
srv; rc=$?; check '인자가 없으면 실패' test "$rc" -ne 0
srv migrate; rc=$?; check '모르는 명령이면 실패' test "$rc" -ne 0
srv run "$M3"; rc=$?; check 'run에 개수가 없으면 실패' test "$rc" -ne 0
srv run "$M3" 0; rc=$?; check 'run 개수가 0이면 실패' test "$rc" -ne 0
srv run 'x;rm -rf /' 1; rc=$?; check 'run 이름에 허용하지 않는 문자가 있으면 실패' test "$rc" -ne 0
srv revert; rc=$?; check 'revert에 이름이 없으면 실패' test "$rc" -ne 0

# ---- show ----
: > "$FAKE_LOG"
DB_NAME=wrong_db DB_PASSWORD=x srv show; rc=$?
check 'show 성공' test "$rc" -eq 0
check '  └ current 릴리스 앱 폴더를 cwd로 씀' grep -qx "migration:show cwd=$base/releases/r1/apps/backend" "$FAKE_LOG"
check '  └ 셸의 DB_* 대신 shared/.env를 씀(가짜 CLI가 DB_NAME 확인)' out_has "[ ] $M2"
check '  └ 대상 DB 표시(DB_TYPE이 없으면 mysql)' out_has '대상 DB: mysql fake_db @ 127.0.0.1:3307 (폴더 dist/migrations, 기록 테이블 migrations)'
check '  └ 비밀번호를 출력하지 않음' out_lacks 'fake-secret-pw'
check '  └ 요약' out_has "적용됨 1개(마지막 $M1), 미적용 2개"
check '  └ 릴리스 커밋 표시' out_has "(commit $(printf 'a%.0s' {1..40}))"

mv "$base/shared/.env" "$work/env.bak"
srv show; rc=$?; check 'shared/.env가 없으면 실패' test "$rc" -ne 0
mv "$work/env.bak" "$base/shared/.env"

# ---- DB_TYPE(#80): shared/.env가 정하고 셸 값은 쓰지 않는다 ----
P1=PostgresBaseline1796828905020
make_release rpg app "$M1" "$M2" "$M3"
PG_MIGRATIONS="$P1" make_release rpg2 app "$M1" "$M2" "$M3"
point_current rpg2
DB_TYPE=postgres srv show; rc=$?
check '셸 DB_TYPE=postgres는 무시(shared/.env에 없으면 mysql)' test "$rc" -eq 0
check '  └ mysql 폴더 목록' out_has "[ ] $M2"
check '  └ 대상 DB에 mysql 표시' out_has '대상 DB: mysql fake_db'

cp "$base/shared/.env" "$work/env.bak"
printf 'DB_TYPE=postgres\nDB_HOST=127.0.0.1\nDB_USERNAME=fake_user\nDB_PASSWORD=fake-secret-pw\nDB_NAME=fake_db\n' > "$base/shared/.env"
set_db '[]'
DB_TYPE=mysql srv show; rc=$?
check 'shared/.env의 DB_TYPE=postgres면 postgres 폴더를 씀' test "$rc" -eq 0
check '  └ 대상 DB 표시(포트 기본 5432, 폴더·기록 테이블)' out_has '대상 DB: postgres fake_db @ 127.0.0.1:5432 (폴더 dist/migrations-postgres, 기록 테이블 migrations_postgres)'
check '  └ postgres 마이그레이션만 목록에 있음' out_has "[ ] $P1"
check '  └ mysql 마이그레이션은 없음' out_lacks "$M1"
check '  └ 비밀번호를 출력하지 않음' out_lacks 'fake-secret-pw'

point_current rpg
srv show; rc=$?
check 'DB_TYPE=postgres인데 릴리스에 dist/migrations-postgres가 없으면 실패' test "$rc" -ne 0
check '  └ 메시지' out_has 'dist/migrations-postgres가 없습니다'

sed -i 's/^DB_TYPE=postgres$/DB_TYPE=oracle/' "$base/shared/.env"
srv show; rc=$?
check 'DB_TYPE이 mysql·postgres가 아니면 실패' test "$rc" -ne 0
check '  └ 메시지' out_has 'DB_TYPE(oracle)'
mv "$work/env.bak" "$base/shared/.env"
point_current r1
set_db "[{\"id\":1,\"name\":\"$M1\"}]"

exec 8>"$work/deploy.lock"; flock -n 8
srv show; rc=$?
check '배포가 잠금을 잡고 있으면 실패' test "$rc" -ne 0
check '  └ 잠금 메시지' out_has '진행 중'
exec 8>&-

FAKE_FAIL=migration:show srv show; rc=$?
check 'migration:show가 실패하면 실패' test "$rc" -ne 0
check '  └ CLI 오류를 보여 줌' out_has 'fake failure'

# ---- run: 서버 재확인 ----
: > "$FAKE_LOG"
srv run "$M3" 1; rc=$?
check '개수가 다르면 run 거부' test "$rc" -ne 0
check '  └ 상태가 바뀌었다는 메시지' out_has '확인한 뒤 상태가 바뀌었습니다'
srv run "$M2" 2; rc=$?
check '마지막 이름이 다르면 run 거부' test "$rc" -ne 0
check '  └ migration:run을 부르지 않음' not_ran migration:run

srv run "$M3" 2; rc=$?
check 'run 성공' test "$rc" -eq 0
check '  └ 미적용 2개를 적용' applied_is "$M1,$M2,$M3"
check '  └ 실행 뒤 요약' out_has "적용됨 3개(마지막 $M3), 미적용 0개"
srv run "$M3" 1; rc=$?
check '적용할 것이 없으면 run 거부' test "$rc" -ne 0

set_db "[{\"id\":1,\"name\":\"$M1\"}]"
FAKE_FAIL=migration:run srv run "$M3" 2; rc=$?
check 'migration:run이 실패하면 실패' test "$rc" -ne 0
check '  └ 실행 뒤 상태를 보여 줌' out_has '미적용 2개'

FAKE_BROKEN="$work/broken" srv run "$M3" 2; rc=$?
check 'run 뒤 show가 실패하면 실패' test "$rc" -ne 0
check '  └ run 종료 코드를 함께 보고' out_has 'migration:run 종료 코드 0'
rm -f "$work/broken"

# ---- revert: id가 가장 큰 것을 되돌림 ----
set_db "[{\"id\":1,\"name\":\"$M1\"},{\"id\":3,\"name\":\"$M2\"},{\"id\":2,\"name\":\"$M3\"}]"
srv revert "$M3"; rc=$?
check '마지막 적용(id 최대)이 아닌 이름이면 revert 거부' test "$rc" -ne 0
srv revert "$M2"; rc=$?
check 'revert 성공(화면 순서가 아니라 id 순서로 마지막)' test "$rc" -eq 0
check '  └ 하나만 되돌림' applied_is "$M1,$M3"
check '  └ 완료 메시지' out_has "되돌리기 완료: $M2"
set_db '[]'
srv revert "$M1"; rc=$?
check '적용된 것이 없으면 revert 거부' test "$rc" -ne 0

# ---- CLI가 루트 node_modules에만 있는 릴리스 ----
make_release r2 root "$M1"
point_current r2
set_db '[]'
srv show; rc=$?
check '루트 node_modules의 typeorm CLI도 찾음' test "$rc" -eq 0
check '  └ 미적용 표시' out_has "[ ] $M1"

# ---- 이름이 정규식에 맞지 않는 마이그레이션(목록·개수 확인에서 빠지므로 거부) ----
make_release r3 app "$M1" add-bar-1700000000004
point_current r3
set_db '[]'
srv show; rc=$?
check '이름 형식이 다른 마이그레이션이 있으면 실패' test "$rc" -ne 0
check '  └ 그 이름을 보여 줌' out_has 'add-bar-1700000000004'
point_current r1

# ---- 로컬 래퍼(가짜 ssh) ----
set_db "[{\"id\":1,\"name\":\"$M1\"}]"
: > "$FAKE_SSH_LOG"
wrap '' show; rc=$?
check '래퍼 show 성공' test "$rc" -eq 0
check '  └ PROD_SSH_HOST로 접속' grep -qx test-host "$FAKE_SSH_LOG"
check '  └ 서버 show 출력' out_has "[ ] $M3"
wrap '' migrate; rc=$?
check '래퍼에 모르는 명령이면 실패' test "$rc" -ne 0

wrap 'y' run; rc=$?
check '개수 대신 y를 입력하면 run 취소' test "$rc" -ne 0
check '  └ 적용하지 않음' applied_is "$M1"
check '  └ 적용 예정 목록을 보여 줌' out_has "  $M3"
FAKE_EAT_STDIN=1 wrap '2' run; rc=$?
check '개수를 입력하면 run 성공(자식이 stdin을 읽어도 스크립트가 끝까지 돎)' test "$rc" -eq 0
check '  └ 모두 적용' applied_is "$M1,$M2,$M3"
check '  └ 완료 메시지' out_has '마이그레이션 적용 완료'
wrap '' run; rc=$?
check '적용할 것이 없으면 래퍼 run은 묻지 않고 끝남' test "$rc" -eq 0
check '  └ 메시지' out_has '적용할 마이그레이션이 없습니다'

wrap 'y' revert; rc=$?
check 'revert 대신 y를 입력하면 취소' test "$rc" -ne 0
check '  └ 되돌리지 않음' applied_is "$M1,$M2,$M3"
wrap 'revert' revert; rc=$?
check 'revert를 입력하면 revert 성공' test "$rc" -eq 0
check '  └ 마지막 하나만 되돌림' applied_is "$M1,$M2"

if [[ "$failures" -gt 0 ]]; then echo "migrate-ec2.sh 테스트 실패 $failures건"; exit 1; fi
echo 'migrate-ec2.sh 테스트 통과'
