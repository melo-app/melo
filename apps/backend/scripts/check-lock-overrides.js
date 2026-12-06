#!/usr/bin/env node
// 루트 package.json의 overrides가 package-lock.json에 실제로 반영돼 있는지 검사한다(#25).
//
// npm 10.8.2는 workspaces 프로젝트에서 lock이 이미 있으면 overrides를 기존 노드에 반영하지 않고,
// `npm dedupe` 등으로 lock을 다시 풀면 overrides로 올린 노드를 원래(취약) 버전으로 되돌린다.
// 그래서 lock만 읽어서, overrides에 적은 부모 패키지 아래에서 Node가 실제로 찾게 될 자식 패키지의
// 버전이 overrides 값과 같은지 본다. 네트워크·node_modules를 쓰지 않는다.
//
// 지원하는 overrides 형태(정확한 버전만):
//   { "<부모>": { "<자식>": "1.2.3" } }   부모 아래의 자식만
//   { "<패키지>": "1.2.3" }                 lock 안의 모든 같은 이름 패키지
// 사용: node apps/backend/scripts/check-lock-overrides.js (make backend-deps-check)
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const nodes = lock.packages || {};
const overrides = pkg.overrides || {};
const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const errors = [];
let checked = 0;

// lock 키의 패키지 이름(마지막 node_modules/ 뒤). workspace 폴더 자체(apps/backend 등)는 null.
function nameOf(key) {
  const i = key.lastIndexOf('node_modules/');
  return i === -1 ? null : key.slice(i + 'node_modules/'.length);
}

// Node의 require 해석처럼 from 폴더에서 위로 올라가며 node_modules/<name>을 찾는다.
function resolveFrom(from, name) {
  const parts = from ? from.split('/') : [];
  for (let n = parts.length; n >= 0; n -= 1) {
    const base = parts.slice(0, n).join('/');
    const key = (base ? `${base}/` : '') + `node_modules/${name}`;
    if (nodes[key]) return key;
  }
  return null;
}

function expectExact(label, version) {
  if (typeof version !== 'string' || !EXACT.test(version)) {
    errors.push(`${label}: 정확한 버전(1.2.3)만 지원합니다. 받은 값: ${JSON.stringify(version)}`);
    return false;
  }
  return true;
}

for (const [name, spec] of Object.entries(overrides)) {
  if (typeof spec === 'string') {
    if (!expectExact(`overrides.${name}`, spec)) continue;
    for (const [key, node] of Object.entries(nodes)) {
      if (nameOf(key) !== name || node.link) continue;
      checked += 1;
      if (node.version !== spec) errors.push(`${key}: ${node.version} (overrides ${spec})`);
    }
    continue;
  }
  const parents = Object.keys(nodes).filter((key) => nameOf(key) === name && !nodes[key].link);
  if (parents.length === 0) errors.push(`overrides.${name}: lock에 이 패키지가 없습니다`);
  for (const [child, version] of Object.entries(spec)) {
    if (child === '.') continue;
    if (!expectExact(`overrides.${name}.${child}`, version)) continue;
    for (const parentKey of parents) {
      checked += 1;
      const found = resolveFrom(parentKey, child);
      if (!found) {
        errors.push(`${parentKey} → ${child}: lock에서 찾지 못했습니다 (overrides ${version})`);
      } else if (nodes[found].version !== version) {
        errors.push(`${parentKey} → ${found}: ${nodes[found].version} (overrides ${version})`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error('package-lock.json이 루트 package.json overrides와 다릅니다:');
  for (const e of errors) console.error(`  - ${e}`);
  console.error(
    '`npm dedupe` 등으로 lock이 다시 풀렸을 수 있습니다. 고치는 방법은 apps/backend/CLAUDE.md "X를 바꾸면 Y도"의 overrides 항목을 보세요.',
  );
  process.exit(1);
}
console.log(`overrides 검사 통과: ${checked}개 위치가 lock과 일치`);
