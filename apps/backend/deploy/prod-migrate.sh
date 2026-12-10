#!/usr/bin/env bash
# 운영 DB 마이그레이션 로컬 래퍼(make prod-migrate-show·prod-migrate-run·prod-migrate-revert).
# 운영 서버의 current 릴리스에서 migrate-ec2.sh를 ssh로 실행한다. 절차는 apps/backend/docs/deployment.md "DB 마이그레이션".
#   show    적용 상태만 본다(스키마·데이터를 바꾸지 않음. 기록 테이블이 없을 때만 typeorm이 만든다:
#           shared/.env의 DB_TYPE이 mysql(기본)이면 migrations, postgres면 migrations_postgres. 서버 출력 "대상 DB:"에 표시)
#   run     show → 적용 예정 목록 확인 → 개수를 입력하면 서버에서 migration:run
#   revert  show → 마지막으로 적용된 1개 확인 → `revert`를 입력하면 서버에서 migration:revert
# 서버 스크립트는 여기서 확인한 마지막 이름(+개수)이 실행 직전 상태와 다르면 거부한다.
# SSH 호스트는 PROD_SSH_HOST(기본 melo-prod, ~/.ssh/config 별칭. README "운영 DB 마이그레이션").
# 각자의 로컬 PC에서 돈다. macOS 기본 bash 3.2에서도 동작하게 쓴다(mapfile·연관 배열 금지).
set -euo pipefail

HOST="${PROD_SSH_HOST:-melo-prod}"
SSH="${PROD_MIGRATE_SSH:-ssh}" # 테스트(test-migrate-ec2.sh)만 바꾼다
server_script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/migrate-ec2.sh"

[[ $# -eq 1 && "$1" =~ ^(show|run|revert)$ ]] || { echo '인자: show | run | revert' >&2; exit 2; }
cmd="$1"

remote() { "$SSH" "$HOST" bash -s -- "$@" < "$server_script"; }

echo "호스트: $HOST"
if [[ "$cmd" == show ]]; then
  remote show
  exit 0
fi

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
remote show | tee "$tmp"
echo

# migration:show 출력 형식(적용됨 `[X] <id> <이름>`, 미적용 `[ ] <이름>`)은 migrate-ec2.sh와 같이 읽는다.
if [[ "$cmd" == run ]]; then
  # macOS 기본 bash(3.2)에는 mapfile이 없어서 read 루프로 읽는다.
  pending=()
  while IFS= read -r line; do pending+=("$line"); done < <(sed -nE 's/^\[ \] ([A-Za-z0-9_]+)$/\1/p' "$tmp")
  n="${#pending[@]}"
  if [[ "$n" -eq 0 ]]; then echo '적용할 마이그레이션이 없습니다.'; exit 0; fi
  echo "위 대상 DB에 아래 ${n}개를 순서대로 적용합니다(migration:run):"
  printf '  %s\n' "${pending[@]}"
  echo '실행 전에 RDS 스냅샷을 만들어 두기를 권장합니다. 호환이 깨지는 변경이면 코드를 먼저 배포했는지 확인하세요.'
  read -r -p "계속하려면 적용할 개수(${n})를 입력하세요: " answer || answer=''
  [[ "$answer" == "$n" ]] || { echo '취소했습니다.' >&2; exit 1; }
  remote run "${pending[n - 1]}" "$n"
else
  last="$(sed -nE 's/^\[X\] ([0-9]+) ([A-Za-z0-9_]+)$/\1 \2/p' "$tmp" | sort -n | tail -1 | cut -d' ' -f2)"
  [[ -n "$last" ]] || { echo '되돌릴 마이그레이션이 없습니다.' >&2; exit 1; }
  echo "위 대상 DB에서 마지막으로 적용된 마이그레이션 하나를 되돌립니다(migration:revert, down() 실행):"
  echo "  $last"
  echo '컬럼·테이블을 지우는 down()이면 데이터가 사라집니다. 실행 전에 RDS 스냅샷을 권장합니다.'
  read -r -p '계속하려면 revert를 입력하세요: ' answer || answer=''
  [[ "$answer" == revert ]] || { echo '취소했습니다.' >&2; exit 1; }
  remote revert "$last"
fi
