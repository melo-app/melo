#!/usr/bin/env bash
# 앱 출시 빌드 판정(.github/workflows/mobile-release.yml이 부른다, #104).
# 사용: release-version.sh <이전 커밋> <이번 커밋>
# 두 커밋의 apps/mobile/app.config.ts에서 version(사용자에게 보이는 앱 버전, x.y.z)을 읽어 비교하고
# GITHUB_OUTPUT 형식으로 출력한다.
#   version=<이번 version>
#   bumped=true    이번 version이 더 크다 → 스토어 빌드
#   bumped=false   같다 → 빌드하지 않는다
# 이번 version이 더 작거나 어느 쪽이든 읽을 수 없으면 실패한다(조용히 빌드를 건너뛰지 않게).
# 읽는 줄은 app.config.ts 최상위의 `  version: "x.y.z",` 하나다. 형식을 바꾸면 이 스크립트와 테스트도 고친다.
# 테스트: apps/mobile/scripts/test-release-version.sh(`make mobile-release-test`, make check·CI에 포함).
set -uo pipefail

CONFIG=apps/mobile/app.config.ts

# read_version <커밋>: 그 커밋의 version을 출력한다. 없거나 x.y.z가 아니거나 여러 개면 실패한다.
read_version() {
  local value
  # 빈 값이면 `git show ":<경로>"`가 커밋이 아니라 스테이징 영역(index)을 읽어 버린다.
  if [[ -z "$1" ]]; then
    echo "커밋이 비어 있습니다" >&2
    return 1
  fi
  value=$(git show "$1:$CONFIG" 2> /dev/null | sed -nE 's/^  version: "([^"]*)",[[:space:]]*$/\1/p')
  if [[ ! "$value" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "${1}의 ${CONFIG}에서 version(x.y.z)을 읽지 못했습니다(읽은 값: '${value//$'\n'/ }')" >&2
    return 1
  fi
  echo "$value"
}

# is_greater <a> <b>: x.y.z를 자리마다 숫자로 비교해 a가 더 크면 성공한다(1.10.0 > 1.9.0).
is_greater() {
  local -a a b
  local i
  IFS=. read -r -a a <<< "$1"
  IFS=. read -r -a b <<< "$2"
  for i in 0 1 2; do
    ((10#${a[i]} > 10#${b[i]})) && return 0
    ((10#${a[i]} < 10#${b[i]})) && return 1
  done
  return 1
}

if [[ $# -ne 2 ]]; then
  echo "사용: $0 <이전 커밋> <이번 커밋>" >&2
  exit 2
fi
before=$(read_version "$1") || exit 1
after=$(read_version "$2") || exit 1

if [[ "$after" == "$before" ]]; then
  bumped=false
  echo "version ${after} 그대로 → 스토어 빌드 안 함" >&2
elif is_greater "$after" "$before"; then
  bumped=true
  echo "version ${before} → ${after} → 스토어 빌드" >&2
else
  echo "version이 내려갔습니다(${before} → ${after}). 스토어는 이전보다 큰 version만 받습니다" >&2
  exit 1
fi
# 판정이 끝난 뒤에만 출력한다(실패하면 GITHUB_OUTPUT에 아무것도 남기지 않는다).
echo "version=$after"
echo "bumped=$bumped"
