# EC2 자동 배포

백엔드는 루트 `.github/workflows/deploy.yml`이 EC2 한 대에 배포합니다. 서버에서는 설치·빌드하지 않습니다(메모리 911MB). GitHub Actions가 테스트·빌드를 하고 실행에 필요한 파일을 tar로 묶어 보내면, 서버는 그 tar를 새 릴리스 폴더에 풀고 링크를 바꾼 뒤 재시작합니다.

## 언제 배포되나

- `main` push 중 `apps/backend/**`(문서 `*.md`·`docs/` 제외), 루트 `package.json`·`package-lock.json`·`.nvmrc`, `deploy.yml`이 바뀐 경우. 웹·앱 코드와 `packages/api-types`(웹·앱용 생성 타입, 운영 백엔드는 쓰지 않음)만 바뀐 push는 배포하지 않습니다. 다만 웹·앱 의존성을 바꿔도 루트 `package-lock.json`이 바뀌므로 그때는 배포(재시작)됩니다.
- 옛 실행을 다시 돌려도(Re-run) 운영이 뒤로 가지 않습니다. 이 커밋이 `main`에 있고, `main`에서 위 경로를 마지막으로 바꾼 커밋을 포함할 때만 배포합니다(`Refuse stale commit` 단계).
- Actions → Deploy backend to EC2 → Run workflow로 `main`을 수동 배포할 수 있습니다.
- **전환 스위치**: 저장소 변수(Settings → Secrets and variables → Actions → Variables) `DEPLOY_ENABLED`가 `true`일 때만 job이 돕니다. 변수가 없거나 다른 값이면 job은 skip됩니다. 끄려면 변수를 지우거나 `false`로 바꿉니다.
- 배포는 `production-deploy` 그룹으로 하나씩 순서대로 처리합니다. 서버에서도 잠금(`flock ~/.melo-deploy.lock`)으로 겹치는 실행을 막습니다.
- DB 마이그레이션·데이터 변경은 배포 때 실행하지 않습니다.
- TODO(전환 이슈에서 결정): 전환 뒤 운영 DB 마이그레이션을 어디서 실행할지 정하지 않았습니다. 릴리스에는 `src`와 devDependencies(`ts-node`)가 없습니다. `src/config/typeorm.datasource.ts`의 `dist/...` 경로는 cwd를 기준으로 풀립니다. 그리고 `~/menu-ranker`는 더 이상 갱신되지 않으므로, 그 폴더에서 돌리면 옛 마이그레이션만 보입니다.

## 흐름

1. Actions(`ubuntu-24.04`, x86_64, Node는 `.nvmrc`): 옛 커밋 검사 → `make install` → `make backend-test` → `make backend-build`.
2. `apps/backend/deploy/pack-release.sh`가 tar를 만듭니다. 임시 폴더에서 `npm ci --omit=dev -w apps/backend`로 **백엔드 운영 의존성만** 설치하므로 웹·앱 의존성과 devDependencies는 들어가지 않습니다. 크기는 약 54MB(풀면 약 300MB)입니다.
   - `release.json`: 커밋, Node 버전, 플랫폼, 아키텍처
   - `apps/backend/package.json`, `apps/backend/dist/`, `apps/backend/node_modules/`
   - `node_modules/`: npm이 루트로 끌어올린 백엔드 의존성이 있을 때만
3. tar를 `/tmp/melo-backend-<sha>.tar.gz`로 보내고 `apps/backend/deploy/deploy-ec2.sh`를 ssh로 실행합니다. 서버 스크립트는 다음 순서로 동작합니다.
   1. 인자를 검사하고 잠금을 잡습니다.
   2. pm2 앱 `main`의 실행 파일·cwd가 아래 경로인지 확인합니다. 다르면 중단합니다. pm2가 옛 경로를 가리키면 옛 코드만 재시작되는데도 health는 통과해서, 실패를 성공으로 잘못 보게 되기 때문입니다.
   3. `releases/<UTC시각>-<sha7>/`에 tar를 풉니다. `release.json`의 Node 버전·플랫폼·아키텍처가 서버 `node`와 다르면 중단합니다(네이티브 모듈 `sharp` 때문).
   4. `current` 링크를 새 릴리스로 바꾸고 `pm2 restart main`을 실행합니다. 그 뒤 `.env`의 `PORT`로 `http://127.0.0.1:<PORT>/health`를 2초 간격으로 최대 30회 조회합니다.
   5. 성공하면 `pm2 save`를 하고 최근 3개 릴리스만 남깁니다(현재·이전 릴리스는 지우지 않음). 이 뒷정리가 실패하면 경고만 남기고 배포는 성공으로 끝납니다(새 릴리스는 이미 서비스 중).
   6. 실패하면 `current`를 이전 릴리스로 되돌리고 다시 재시작합니다. 배포는 실패로 끝나고, 실패한 릴리스 폴더는 원인 확인용으로 남습니다.

재시작하는 동안 짧은 중단이 생길 수 있습니다. 같은 tar를 로컬에서 만들어 보려면 `make backend-release`(→ `apps/backend/release/`)를 실행합니다. 서버 스크립트 테스트는 `make backend-deploy-test`이고 `make check`에 포함돼 있습니다.

## 서버 구성

- Ubuntu, x86_64, Node 20.20.1(`/home/ubuntu/.nvm/versions/node/v20.20.1/bin`), 전역 pm2

```
/home/ubuntu/melo-backend/
  releases/<UTC시각>-<sha7>/   tar를 푼 릴리스(최근 3개)
  current -> releases/...      지금 실행 중인 릴리스
  shared/                      .env, 인증서 등 서버 전용 파일
```

- pm2 앱 `main`: 실행 파일 `/home/ubuntu/melo-backend/current/apps/backend/dist/main.js`, cwd `/home/ubuntu/melo-backend/shared`
- 백엔드는 `.env`를 cwd에서 읽습니다. 그래서 `.env`와, `.env`에 상대 경로로 적힌 파일(예: `VECTOR_DB_SSL_CA_PATH`)은 `shared/`를 기준으로 찾습니다. 릴리스가 바뀌어도 그대로입니다.
- 링크 경로로 실행해도 Node는 실제 경로(`releases/...`)를 기준으로 `node_modules`를 찾습니다. 재시작할 때마다 새 링크 대상을 읽습니다.

## GitHub 설정

| 종류 | 이름 | 용도 |
|---|---|---|
| Secret | `EC2_HOST` | EC2 접속 호스트 |
| Secret | `EC2_SSH_KEY` | 자동 배포 전용 SSH 개인키 |
| Secret | `EC2_KNOWN_HOSTS` | 확인된 EC2 SSH 호스트 공개키 |
| Variable | `DEPLOY_ENABLED` | `true`일 때만 배포(전환 스위치) |

서버의 `~/.ssh/authorized_keys`에는 배포 전용 공개키를 등록합니다. EC2 SSH 보안 그룹은 Actions 실행 환경의 접속을 허용해야 합니다. 개인키와 운영 `.env`는 저장소에 커밋하지 않습니다.

## 처음 전환하기(menu-ranker 배포 → 이 저장소)

서버에서 사용자가 직접 진행합니다. 옛 배포는 `/home/ubuntu/menu-ranker`에서 `git merge` → `npm ci` → `pm2 restart main` 순서였습니다.

1. **확인**
   - `uname -m`가 `x86_64`인지 봅니다. `aarch64`면 `deploy.yml`의 `runs-on`을 `ubuntu-24.04-arm`으로 바꾼 뒤 진행합니다.
   - `~/.nvm/versions/node/v20.20.1/bin/node -v`가 `v20.20.1`인지 봅니다.
   - `df -h ~ /tmp`로 여유 공간이 1.5GB 이상인지 봅니다. 릴리스 하나가 풀면 약 300MB이고, 최근 3개와 실패한 릴리스, 새로 푸는 릴리스, tar(54MB)가 동시에 있을 수 있습니다.
   - `pm2 describe main`의 script path·exec cwd·interpreter args 등을 그대로 적어 둡니다. 되돌릴 때 씁니다.
2. **menu-ranker 배포 끄기**: `3hyeonS/menu-ranker`의 Deploy workflow를 끕니다(Actions → workflow → Disable workflow). 켜 둔 채로 두면 옛 배포가 `~/menu-ranker`에서 `npm ci`를 돌리고, 바뀐 pm2 앱을 재시작합니다.
3. **폴더와 서버 전용 파일**
   ```sh
   mkdir -p ~/melo-backend/releases ~/melo-backend/shared && chmod 700 ~/melo-backend/shared
   cp -p ~/menu-ranker/.env ~/melo-backend/shared/.env
   cd ~/menu-ranker && git status --porcelain --ignored | grep -vE ' (node_modules|dist)/$'   # .env 말고 서버 전용 파일이 있는지
   ```
   `.env`가 상대 경로로 가리키는 파일(인증서 등)도 `shared/`의 같은 상대 위치로 복사합니다.
4. **부트스트랩 릴리스**: 지금 돌고 있는 `~/menu-ranker` 빌드를 첫 릴리스로 연결합니다. 코드는 그대로 두고 pm2 경로만 먼저 바꿔서, 문제가 생기면 그 원인을 경로 변경 하나로 좁힐 수 있습니다. 첫 실제 배포가 실패했을 때 되돌아갈 곳도 이 릴리스입니다.
   ```sh
   mkdir -p ~/melo-backend/releases/00000000T000000Z-bootstrap/apps
   ln -s /home/ubuntu/menu-ranker ~/melo-backend/releases/00000000T000000Z-bootstrap/apps/backend
   ln -sfn /home/ubuntu/melo-backend/releases/00000000T000000Z-bootstrap ~/melo-backend/current
   ```
5. **pm2 앱 경로 바꾸기**(이때 몇 초 중단). 1에서 적은 옵션(인자, 메모리 제한 등)이 있었다면 같이 넘깁니다.
   ```sh
   pm2 delete main
   pm2 start /home/ubuntu/melo-backend/current/apps/backend/dist/main.js --name main --cwd /home/ubuntu/melo-backend/shared
   pm2 save
   pm2 describe main     # script path가 current/... 그대로인지, exec cwd가 shared인지
   curl -fsS http://127.0.0.1:<PORT>/health
   ```
   pm2는 script path를 링크를 풀지 않고 그대로 저장합니다(`path.resolve`). 그래서 재시작할 때마다 `current`가 가리키는 릴리스가 실행됩니다. `pm2 describe main`이 `releases/...` 경로를 보여 주면 배포 스크립트가 경로 확인에서 멈추므로, 그때는 진행하지 말고 원인을 먼저 확인합니다.
6. **GitHub**: 이 저장소에 Secrets 3개를 기존 값으로 등록하고, 변수 `DEPLOY_ENABLED=true`를 만듭니다.
7. **첫 배포**: Actions에서 Run workflow로 `main`을 배포합니다. 로그 끝의 `배포 성공`, `pm2 describe main`, `/health`를 확인합니다. 부트스트랩 릴리스는 배포가 3번 더 성공하면 자동으로 지워집니다(링크만 지우고 `~/menu-ranker`는 남습니다).

## 되돌리기

- **자동**: 새 릴리스가 health check를 통과하지 못하면 배포 스크립트가 이전 릴리스로 되돌립니다.
- **이전 릴리스로 직접**(배포는 성공했지만 동작이 잘못됐을 때): 다른 배포와 겹치지 않게 같은 잠금을 잡고 바꿉니다.
  ```sh
  ls ~/melo-backend/releases
  flock -n ~/.melo-deploy.lock -c 'ln -sfn /home/ubuntu/melo-backend/releases/<이전 릴리스> /home/ubuntu/melo-backend/current.tmp && mv -Tf /home/ubuntu/melo-backend/current.tmp /home/ubuntu/melo-backend/current && pm2 restart main'
  ```
  그다음 커밋이 다시 배포되면 그 릴리스로 바뀝니다. 원인을 고칠 때까지 `DEPLOY_ENABLED`를 꺼 둡니다.
- **옛 방식으로 완전히**: `DEPLOY_ENABLED`를 끄고, `pm2 delete main` 뒤 전환 1에서 적어 둔 원래 설정으로 `pm2 start`를 한 다음 `pm2 save`를 합니다. 그 뒤 menu-ranker Deploy workflow를 다시 켭니다. 부트스트랩 릴리스가 남아 있는 동안에는 `~/menu-ranker`를 지우지 않습니다.

## 실패 확인

Actions 로그에서 실패한 단계를 봅니다. 서버에서는 `pm2 status`, `pm2 logs main`, `ls -l ~/melo-backend/current`로 확인합니다. 배포 스크립트가 중단하는 경우는 다음과 같습니다.

| 메시지 | 원인 |
|---|---|
| 다른 배포가 진행 중 | 수동 배포 등 다른 실행이 잠금을 잡고 있음 |
| shared/.env가 없습니다 | 전환 절차 3을 하지 않음 |
| pm2 앱의 실행 파일·cwd가 … 아닙니다 | pm2가 옛 경로를 가리킴(전환 절차 5) |
| release.json이 이 서버와 맞지 않습니다 | 빌드와 서버의 Node 버전·아키텍처가 다름 |
| health check를 통과하지 못했습니다 | 새 코드가 뜨지 않음. 이전 릴리스로 되돌린 뒤 `pm2 logs main` 확인 |
