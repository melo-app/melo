#!/usr/bin/env bash
# 운영 EC2에서 실행되는 백엔드 배포 스크립트. 배포 workflow(.github/workflows/deploy.yml)가 ssh로 넘긴다:
#   ssh ubuntu@EC2 bash -s -- <커밋 SHA> /tmp/melo-backend-<커밋 SHA>.tar.gz < apps/backend/deploy/deploy-ec2.sh
# tar는 apps/backend/deploy/pack-release.sh가 만든다. 서버에서는 설치·빌드하지 않는다(메모리 911MB).
#
# 서버 폴더(설명·복구 방법은 apps/backend/docs/deployment.md "서버 구성"):
#   /home/ubuntu/melo-backend/releases/<UTC시각>-<sha7>/   tar를 푼 릴리스. 최근 KEEP_RELEASES개만 남긴다
#   /home/ubuntu/melo-backend/current -> releases/...      지금 돌고 있는 릴리스(심볼릭 링크)
#   /home/ubuntu/melo-backend/shared/                      .env·인증서 등 서버 전용 파일. pm2 앱의 cwd
# pm2 앱 `main`은 실행 파일 current/apps/backend/dist/main.js, cwd shared로 등록돼 있어야 한다.
#
# 흐름: 인자 검사 → 잠금 → pm2 앱 경로 확인 → 새 릴리스 폴더에 풀기 → release.json(Node·아키텍처) 확인
#       → current 링크 교체 → pm2 restart → /health 확인 → 성공이면 pm2 save·오래된 릴리스 정리
#       → 실패면 이전 릴리스로 링크를 되돌리고 재시작(배포는 실패로 끝난다).
# 아래 환경변수 기본값은 운영 서버 값이다. ssh는 환경변수를 넘기지 않으므로 운영에서는 기본값을 쓴다.
# 다른 값은 테스트(test-deploy-ec2.sh)만 쓴다.
set -euo pipefail

BASE="${DEPLOY_BASE:-/home/ubuntu/melo-backend}"
LOCK_FILE="${DEPLOY_LOCK_FILE:-/home/ubuntu/.melo-deploy.lock}"
NODE_BIN_DIR="${DEPLOY_NODE_BIN_DIR:-/home/ubuntu/.nvm/versions/node/v20.20.1/bin}"
ARTIFACT_DIR="${DEPLOY_ARTIFACT_DIR:-/tmp}"
PM2_APP="${DEPLOY_PM2_APP:-main}"
KEEP_RELEASES="${DEPLOY_KEEP_RELEASES:-3}"
HEALTH_ATTEMPTS="${DEPLOY_HEALTH_ATTEMPTS:-30}"
HEALTH_INTERVAL="${DEPLOY_HEALTH_INTERVAL:-2}"

fail() { echo "배포 중단: $*" >&2; exit 1; }
# pm2 CLI는 데몬이 없으면 새로 띄우는데, 그 데몬이 잠금 fd 9를 물려받으면 배포가 끝나도 잠금이 풀리지 않는다.
# 그래서 pm2에는 fd 9를 닫고 넘긴다.
pm2() { command pm2 "$@" 9>&-; }

[[ $# -eq 2 ]] || fail '인자는 <커밋 SHA> <tar 경로> 두 개입니다'
commit="$1"
artifact="$2"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || fail "커밋 SHA 형식이 아닙니다: $commit"
[[ "$artifact" == "$ARTIFACT_DIR/melo-backend-${commit}.tar.gz" ]] || fail "tar 경로가 예상과 다릅니다: $artifact"
[[ "$KEEP_RELEASES" =~ ^[0-9]+$ && "$KEEP_RELEASES" -ge 2 ]] || fail 'KEEP_RELEASES는 2 이상이어야 합니다(현재와 이전 릴리스)'

export PATH="$NODE_BIN_DIR:$PATH"

# Actions 배포와 수동 배포가 겹치지 않게 막는다. fd 9가 열려 있는 동안(스크립트가 끝날 때까지) 잠금이 유지된다.
exec 9>"$LOCK_FILE"
flock -n 9 || fail '다른 배포가 진행 중입니다'

releases="$BASE/releases"
shared="$BASE/shared"
current="$BASE/current"
entry="apps/backend/dist/main.js"

test -f "$shared/.env" || fail "$shared/.env가 없습니다(docs/deployment.md \"서버 구성\" 참고)"
test -f "$artifact" || fail "tar가 없습니다: $artifact"
mkdir -p "$releases"

# pm2가 옛 경로(예: /home/ubuntu/menu-ranker)를 가리키면 옛 코드만 재시작되고 health가 통과해 성공처럼 보인다.
# 그래서 실행 파일과 cwd가 current·shared인지 먼저 확인한다.
pm2_paths="$(pm2 jlist | node -e '
  let s = "";
  process.stdin.on("data", (d) => (s += d)).on("end", () => {
    const line = s.split("\n").reverse().find((l) => l.trim().startsWith("["));
    const app = JSON.parse(line || "[]").find((p) => p.name === process.argv[1]);
    if (app) console.log(app.pm2_env.pm_exec_path + "\n" + app.pm2_env.pm_cwd);
  });
' "$PM2_APP")" || fail 'pm2 jlist를 읽지 못했습니다'
[[ -n "$pm2_paths" ]] || fail "pm2 앱 '$PM2_APP'이 없습니다"
pm2_exec="$(sed -n 1p <<<"$pm2_paths")"
pm2_cwd="$(sed -n 2p <<<"$pm2_paths")"
[[ "$pm2_exec" == "$current/$entry" ]] || fail "pm2 앱 '$PM2_APP'의 실행 파일이 $current/$entry가 아닙니다: $pm2_exec"
[[ "${pm2_cwd%/}" == "$shared" ]] || fail "pm2 앱 '$PM2_APP'의 cwd가 $shared가 아닙니다: $pm2_cwd"

previous=""
if [[ -L "$current" ]]; then previous="$(readlink "$current")"; fi

new="$releases/$(date -u +%Y%m%dT%H%M%SZ)-${commit:0:7}"
created=0
switched=0
cleanup() {
  # 이번 실행이 만든 릴리스를 링크로 바꾸기 전에 실패하면 지운다. 이미 있던 폴더(created=0)는 건드리지 않는다.
  if [[ "$created" -eq 1 && "$switched" -eq 0 && "$new" == "$releases/"* && -d "$new" ]]; then rm -rf "$new"; fi
}
trap cleanup EXIT

mkdir "$new" 2>/dev/null || fail "릴리스 폴더가 이미 있습니다: $new"
created=1
tar -xzf "$artifact" -C "$new"
test -f "$new/$entry" || fail "tar에 $entry가 없습니다"
test -f "$new/release.json" || fail 'tar에 release.json이 없습니다'

# 빌드 머신과 서버의 Node 버전·플랫폼·아키텍처가 다르면 네이티브 모듈(sharp)이 맞지 않는다.
node -e '
  const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const errors = [];
  if (r.commit !== process.argv[2]) errors.push(`commit ${r.commit} != ${process.argv[2]}`);
  for (const k of ["node", "platform", "arch"]) {
    const here = k === "node" ? process.version : process[k];
    if (r[k] !== here) errors.push(`${k}: 빌드 ${r[k]} / 서버 ${here}`);
  }
  if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
' "$new/release.json" "$commit" || fail 'release.json이 이 서버와 맞지 않습니다'

# PORT는 지금과 같이 .env에서 읽는다(없으면 3000). dotenv는 새 릴리스의 의존성에서 찾는다.
port="$(cd "$shared" && node -e '
  require(require.resolve("dotenv", { paths: [process.argv[1]] })).config();
  console.log(process.env.PORT || 3000);
' "$new/apps/backend")"

# 링크를 원자적으로 바꾼다: 임시 링크를 만든 뒤 rename(mv -T)으로 덮어쓴다.
point_current_to() {
  ln -sfn "$1" "$current.tmp"
  mv -Tf "$current.tmp" "$current"
}

healthy() {
  local attempt
  for ((attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt++)); do
    if curl --fail --silent --max-time 2 "http://127.0.0.1:${port}/health"; then
      echo
      return 0
    fi
    sleep "$HEALTH_INTERVAL"
  done
  return 1
}

point_current_to "$new"
switched=1
echo "current -> $new"

if pm2 restart "$PM2_APP" && healthy; then
  # 여기부터는 새 릴리스가 이미 서비스 중이다. 뒷정리가 실패해도 경고만 남기고 성공으로 끝낸다.
  pm2 save || echo "경고: pm2 save 실패. 재부팅 전에 서버에서 pm2 save를 다시 실행하세요." >&2
  rm -f "$artifact" || true
  # 오래된 릴리스 정리: 이름(UTC 시각) 순으로 최근 KEEP_RELEASES개만 남기고, 현재·이전 릴리스는 지우지 않는다.
  ls -1 "$releases" | sort | head -n "-$KEEP_RELEASES" | while IFS= read -r old; do
    [[ -n "$old" && "$releases/$old" != "$new" && "$releases/$old" != "$previous" ]] || continue
    rm -rf "${releases:?}/$old" || echo "경고: 오래된 릴리스를 지우지 못했습니다: $old" >&2
  done || true
  echo "배포 성공: $commit ($new)"
  exit 0
fi

echo "새 릴리스가 health check를 통과하지 못했습니다. pm2 logs $PM2_APP을 확인하세요." >&2
if [[ -n "$previous" && -d "$previous" ]]; then
  point_current_to "$previous"
  echo "이전 릴리스로 되돌림: current -> $previous" >&2
  if pm2 restart "$PM2_APP" && healthy; then
    echo '이전 릴리스로 복구했습니다.' >&2
  else
    echo '이전 릴리스도 health check를 통과하지 못했습니다. 서버를 직접 확인하세요.' >&2
  fi
else
  echo '되돌릴 이전 릴리스가 없습니다.' >&2
fi
exit 1
