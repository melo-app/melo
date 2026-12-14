#!/usr/bin/env bash
# release-version.sh 테스트(`make mobile-release-test`, make check·CI에 포함, #104). EAS에 접속하지 않는다.
# 임시 git 저장소에서 app.config.ts의 version을 바꿔 가며 출력(bumped·version)과 exit 코드를 확인하고,
# 마지막으로 이 저장소의 실제 app.config.ts를 읽을 수 있는지 확인한다.
set -uo pipefail

# git hook 등에서 돌 때 이 변수들이 있으면 임시 저장소 대신 실제 저장소를 건드린다.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_COMMON_DIR

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/release-version.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

g() { git -C "$work" -c commit.gpgsign=false "$@"; }
g init -q -b main
g config user.email test@example.com
g config user.name test
mkdir -p "$work/apps/mobile"

# config <version 줄>: 실제 파일처럼 최상위 version 줄과, 읽으면 안 되는 비슷한 줄을 함께 둔 app.config.ts를 커밋한다.
config() {
  cat > "$work/apps/mobile/app.config.ts" << EOF
const config: ExpoConfig = {
  name: "melo",
$1
  runtimeVersion: { policy: "appVersion" },
  plugins: [["some-plugin", {
    version: "9.9.9",
  }]],
};
EOF
  g add -A && g commit -q --no-verify --allow-empty -m "$1" && g rev-parse HEAD
}

failures=0
# expect <기대 exit 코드> <기대 출력(stdout)> <설명> <스크립트 인자>...
expect() {
  local want_code="$1" want_out="$2" name="$3" out code
  shift 3
  out=$(cd "$work" && bash "$script" "$@" 2> "$work/stderr")
  code=$?
  if [[ "$code" == "$want_code" && "$out" == "$want_out" ]]; then
    echo "ok   $name"
  else
    echo "FAIL $name: exit $code(기대 $want_code), 출력 '${out//$'\n'/ | }'(기대 '${want_out//$'\n'/ | }')"
    sed 's/^/     /' "$work/stderr"
    failures=$((failures + 1))
  fi
}

v132=$(config '  version: "1.3.2",')
same=$(config '  version: "1.3.2",')
expect 0 $'version=1.3.2\nbumped=false' "version이 같으면 빌드 안 함" "$v132" "$same"
v133=$(config '  version: "1.3.3",')
expect 0 $'version=1.3.3\nbumped=true' "patch를 올리면 빌드" "$same" "$v133"
v139=$(config '  version: "1.3.9",')
v140=$(config '  version: "1.4.0",')
expect 0 $'version=1.4.0\nbumped=true' "minor를 올리면 빌드" "$v139" "$v140"
v190=$(config '  version: "1.9.0",')
v1100=$(config '  version: "1.10.0",')
expect 0 $'version=1.10.0\nbumped=true' "자리마다 숫자로 비교(1.9.0 → 1.10.0)" "$v190" "$v1100"
expect 1 "" "version을 내리면 실패(1.10.0 → 1.9.0)" "$v1100" "$v190"
dynamic=$(config '  version: getVersion(),')
expect 1 "" "x.y.z 문자열이 아니면 실패" "$v1100" "$dynamic"
indented=$(config '    version: "2.0.0",')
expect 1 "" "최상위(2칸 들여쓰기) version 줄이 없으면 실패" "$v1100" "$indented"
twice=$(config $'  version: "2.0.0",\n  version: "2.0.1",')
expect 1 "" "최상위 version 줄이 두 개면 실패" "$v1100" "$twice"
expect 1 "" "없는 커밋이면 실패" "0123456789abcdef0123456789abcdef01234567" "$v1100"
# 정상 version을 스테이징만 해 둔다. 빈 커밋 인자로 스테이징 영역을 읽으면 아래 두 경우가 성공해 버린다.
printf 'const config = {\n  version: "3.0.0",\n};\n' > "$work/apps/mobile/app.config.ts"
g add -A
expect 1 "" "이번 커밋이 비어 있으면 실패(스테이징 영역을 읽지 않음)" "$v1100" ""
expect 1 "" "이전 커밋이 비어 있으면 실패" "" "$v1100"
expect 2 "" "인자가 두 개가 아니면 사용법 오류" "$v1100"

# 이 저장소의 실제 app.config.ts(작업 트리, 커밋 전 변경 포함)를 읽을 수 있어야 한다.
# 형식이 바뀌면 출시 워크플로보다 여기서(로컬 make check) 먼저 실패한다.
cp "$here/../app.config.ts" "$work/apps/mobile/app.config.ts"
g add -A && g commit -q --no-verify --allow-empty -m real
out=$(cd "$work" && bash "$script" HEAD HEAD 2> "$work/stderr")
if [[ $? -eq 0 && "$out" =~ ^version=[0-9]+\.[0-9]+\.[0-9]+$'\n'bumped=false$ ]]; then
  echo "ok   실제 apps/mobile/app.config.ts의 version을 읽음(${out%%$'\n'*})"
else
  echo "FAIL 실제 apps/mobile/app.config.ts의 version을 읽지 못함"
  sed 's/^/     /' "$work/stderr"
  failures=$((failures + 1))
fi

if [[ "$failures" -gt 0 ]]; then
  echo "실패 ${failures}건" >&2
  exit 1
fi
echo "모두 통과"
