#!/usr/bin/env bash
# 백엔드 배포 tar를 만든다. 배포 workflow(.github/workflows/deploy.yml)와 `make backend-release`가 부른다.
#   사용: pack-release.sh <출력 .tar.gz> [커밋 SHA]
#   먼저 `make backend-build`로 apps/backend/dist를 만들어 둔다.
#
# 서버(EC2, 메모리 911MB)에서는 설치·빌드하지 않으므로 tar 안에 실행에 필요한 것을 모두 넣는다.
#   release.json                 커밋·Node 버전·플랫폼·아키텍처. 서버 node와 다르면 deploy-ec2.sh가 멈춘다
#   apps/backend/package.json
#   apps/backend/dist/           nest build 결과
#   apps/backend/node_modules/   백엔드 운영 의존성(devDependencies 제외)
#   node_modules/                npm이 루트로 끌어올린(hoist) 백엔드 의존성이 있을 때만
# 경로를 모노레포 그대로 두는 이유: 의존성이 apps/backend/node_modules와 루트 node_modules 중 어디에 놓이든
# Node가 위쪽 폴더로 올라가며 찾으므로 그대로 동작한다.
#
# 운영 의존성은 임시 폴더에서 `npm ci --omit=dev -w apps/backend`로 따로 설치한다. 루트 lock 하나로
# 백엔드 workspace만 설치하므로 웹·앱 의존성은 들어가지 않는다. 작업 중인 node_modules는 건드리지 않는다.
set -euo pipefail

out="${1:?출력 tar 경로가 필요합니다}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
commit="${2:-$(git -C "$root" rev-parse HEAD)}"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "커밋 SHA 형식이 아닙니다: $commit" >&2; exit 1; }
[[ -f "$root/apps/backend/dist/main.js" ]] || { echo 'apps/backend/dist가 없습니다. make backend-build를 먼저 실행하세요' >&2; exit 1; }

mkdir -p "$(dirname "$out")"
out="$(cd "$(dirname "$out")" && pwd)/$(basename "$out")"

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

# lock이 workspaces 전체를 기준으로 하므로 모든 workspace의 package.json이 있어야 npm ci가 lock과 맞는다고 본다.
# :(glob)은 *가 /를 넘지 않게 한다(apps/<앱>/package.json만).
(cd "$root" && git ls-files package.json package-lock.json ':(glob)apps/*/package.json' ':(glob)packages/*/package.json') |
  while IFS= read -r f; do
    mkdir -p "$stage/$(dirname "$f")"
    cp "$root/$f" "$stage/$f"
  done

(cd "$stage" && npm ci --omit=dev -w apps/backend --no-audit --no-fund --loglevel=error)

# 루트 node_modules의 workspace 링크(menu-ranker -> ../apps/backend 등)와 npm 내부 기록은 서버에 필요 없다.
if [[ -d "$stage/node_modules" ]]; then
  find "$stage/node_modules" -mindepth 1 -maxdepth 2 -type l | while IFS= read -r link; do
    if [[ "$(readlink "$link")" =~ ^(\.\./)+(apps|packages)/ ]]; then rm "$link"; fi
  done
  rm -f "$stage/node_modules/.package-lock.json"
  find "$stage/node_modules" -mindepth 1 -maxdepth 1 -type d -name '@*' -empty -delete
fi

cp -R "$root/apps/backend/dist" "$stage/apps/backend/dist"
rm -f "$stage/apps/backend/dist/tsconfig.build.tsbuildinfo"

node -e '
  const fs = require("fs");
  const info = {
    commit: process.argv[1],
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    builtAt: new Date().toISOString(),
  };
  fs.writeFileSync(process.argv[2], JSON.stringify(info, null, 2) + "\n");
' "$commit" "$stage/release.json"

entries=(release.json apps/backend/package.json apps/backend/dist)
[[ -d "$stage/apps/backend/node_modules" ]] && entries+=(apps/backend/node_modules)
[[ -d "$stage/node_modules" && -n "$(ls -A "$stage/node_modules")" ]] && entries+=(node_modules)

tar -czf "$out" --owner=0 --group=0 -C "$stage" "${entries[@]}"

echo "만듦: $out ($(du -h "$out" | cut -f1))"
echo "포함: ${entries[*]}"
cat "$stage/release.json"
