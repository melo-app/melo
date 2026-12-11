# EC2 자동 배포

백엔드는 루트 `.github/workflows/deploy.yml`이 EC2 한 대에 배포합니다. 서버에서는 설치·빌드하지 않습니다(메모리 911MB). GitHub Actions가 테스트·빌드를 하고 실행에 필요한 파일을 tar로 묶어 보내면, 서버는 그 tar를 새 릴리스 폴더에 풀고 링크를 바꾼 뒤 재시작합니다.

## 언제 배포되나

- `main` push 중 `apps/backend/**`(문서 `*.md`·`docs/`와 `deploy/Caddyfile` 제외), 루트 `package.json`·`package-lock.json`·`.nvmrc`, `deploy.yml`이 바뀐 경우. 웹·앱 코드와 `packages/api-types`(웹·앱용 생성 타입, 운영 백엔드는 쓰지 않음)만 바뀐 push는 배포하지 않습니다. 다만 웹·앱 의존성을 바꿔도 루트 `package-lock.json`이 바뀌므로 그때는 배포(재시작)됩니다.
- 옛 실행을 다시 돌려도(Re-run) 운영이 뒤로 가지 않습니다. 이 커밋이 `main`에 있고, `main`에서 위 경로를 마지막으로 바꾼 커밋을 포함할 때만 배포합니다(`Refuse stale commit` 단계).
- Actions → Deploy backend to EC2 → Run workflow로 `main`을 수동 배포할 수 있습니다.
- **전환 스위치**: 저장소 변수(Settings → Secrets and variables → Actions → Variables) `DEPLOY_ENABLED`가 `true`일 때만 job이 돕니다. 변수가 없거나 다른 값이면 job은 skip됩니다. 끄려면 변수를 지우거나 `false`로 바꿉니다.
- 배포는 `production-deploy` 그룹으로 하나씩 순서대로 처리합니다. 서버에서도 잠금(`flock ~/.melo-deploy.lock`)으로 겹치는 실행을 막습니다.
- DB 마이그레이션·데이터 변경은 배포 때 실행하지 않습니다. 배포가 끝난 뒤 사람이 따로 실행합니다(아래 "DB 마이그레이션").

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

### 진입점(Caddy, #18)

```
앱·웹 ──HTTPS──▶ melo.ai.kr / www.melo.ai.kr (Route 53 A → EC2 탄력적 IP)
                   └─ Caddy(:443, :80→443 리다이렉트) ──HTTP──▶ 127.0.0.1:3000 (pm2 main)
```

- 2026-12-12에 ALB를 EC2 위 Caddy로 바꿨습니다. Caddy는 HTTPS를 받고 같은 서버의 NestJS로 넘기는 웹 서버(nginx 같은 리버스 프록시)입니다. 인증서(Let's Encrypt) 발급·갱신을 스스로 합니다.
- 설정 원본은 `apps/backend/deploy/Caddyfile`입니다. 서버 `/etc/caddy/Caddyfile`과 같게 둡니다. 배포 tar에 들어가지 않고 이 파일만 바뀐 push는 배포도 돌지 않으므로, 바꿀 때는 머지 뒤 서버에 직접 반영합니다(운영 서버 쓰기라 사용자 승인 후). 검사를 통과한 파일만 `/etc/caddy`에 넣습니다.

  ```sh
  scp apps/backend/deploy/Caddyfile melo-prod:/tmp/Caddyfile       # 노트북(메인 체크아웃)
  caddy validate --config /tmp/Caddyfile --adapter caddyfile        # EC2: 통과할 때만 다음 줄
  sudo install -m 644 /tmp/Caddyfile /etc/caddy/Caddyfile && sudo systemctl reload caddy && rm /tmp/Caddyfile
  curl -fsS https://melo.ai.kr/health                               # Caddy를 거친 확인
  ```
- 인증서는 HTTP-01 방식(80번 포트)으로 받습니다. 80번을 닫으면 갱신이 실패합니다. 만료 30일 전쯤 자동 갱신되고, 기록은 `sudo journalctl -u caddy`에 남습니다.
- 설치: Caddy 공식 apt 저장소(`dl.cloudsmith.io/public/caddy/stable`)의 `caddy` 패키지. systemd 서비스 `caddy`가 부팅 때 자동으로 뜹니다. 미리 빌드된 바이너리라 서버에서 빌드하지 않습니다.
- 프록시 대상 포트 3000은 `shared/.env`에 `PORT`가 없을 때의 기본값입니다. `PORT`를 넣으면 Caddyfile의 `reverse_proxy`도 같이 바꿉니다. 배포 스크립트의 health 확인은 `127.0.0.1:<PORT>`로 직접 하므로 Caddy가 멈추거나 포트가 어긋나도 배포는 성공으로 끝납니다. 배포 뒤에는 `https://melo.ai.kr/health`도 봅니다.
- 3000번 포트는 보안 그룹에서 ALB(같은 보안 그룹)만 받습니다(2026-12-12에 0.0.0.0/0 허용을 뺌). ALB를 지우면 이 규칙도 지우고, 앱을 `127.0.0.1`에만 열지 검토합니다.
- 앱은 프록시 헤더(`X-Forwarded-*`)를 쓰지 않습니다. Caddy는 원래 `Host` 헤더를 그대로 넘깁니다. 응답에는 `via: 1.1 Caddy` 헤더가 붙습니다.
- EC2 공인 IP는 탄력적 IP(`melo-server` 태그)입니다. 인스턴스를 멈췄다 켜도 바뀌지 않습니다. `EC2_HOST`·`EC2_KNOWN_HOSTS`(아래 "GitHub 설정")도 이 IP 기준입니다.
- 되돌리기: Route 53 `melo.ai.kr`·`www` A 레코드를 ALB 별칭으로 되돌립니다. ALB를 지우기 전까지만 가능합니다.

## DB 마이그레이션

운영 DB 마이그레이션은 배포와 분리해 메인 체크아웃에서 사람이 실행하고, `run`·`revert`는 매번 사용자 승인을 받습니다. 운영 서버의 `current` 릴리스(지금 서비스 중인 코드)에 들어 있는 컴파일된 JS(`dist/migrations/*.js`, `dist/config/typeorm.datasource.js`)와 운영 의존성 typeorm CLI로 실행하므로, 배포된 코드와 마이그레이션 버전이 항상 같습니다. devDependencies(`ts-node`)나 RDS 외부 접속은 필요 없습니다.

대상 DB 종류는 서버 `shared/.env`의 `DB_TYPE`(`mysql`|`postgres`, 없으면 `mysql`)이 정하고, 그에 따라 마이그레이션 폴더와 기록 테이블이 갈립니다(#80). 두 DB의 기록이 섞이지 않게 하려는 것입니다.

| `DB_TYPE` | 마이그레이션 폴더(릴리스) | 기록 테이블 |
|---|---|---|
| `mysql`(기본, 2026-12-12 전 운영) | `dist/migrations` | `migrations` |
| `postgres`(**지금 운영**, 2026-12-12부터, #13) | `dist/migrations-postgres`(baseline 하나에서 시작) | `migrations_postgres` |

스키마를 바꾸는 PR은 두 폴더에 같은 변경의 마이그레이션을 하나씩 만듭니다(`apps/backend/CLAUDE.md` "X를 바꾸면 Y도"). 운영을 PostgreSQL로 옮긴 절차(데이터 이전, `shared/.env` 전환, 되돌리기)는 `docs/postgres-cutover.md`에 있습니다(#81, 2026-12-12 전환). 지금 `make prod-migrate-*`의 대상은 PostgreSQL `melo` DB와 `migrations_postgres`입니다. PostgreSQL은 DDL도 트랜잭션 안에서 돌아, 실패한 마이그레이션이 일부만 남지 않습니다.

```sh
make prod-migrate-show     # 적용 상태 보기. 스키마·데이터를 바꾸지 않음(아래 "주의")
make prod-migrate-run      # 미적용 마이그레이션 적용
make prod-migrate-revert   # 마지막으로 적용된 1개 되돌리기
make prod-migrate-show PROD_SSH_HOST=<다른 별칭>   # 호스트 기본값은 melo-prod(README "운영 DB 마이그레이션")
```

### 동작

로컬 `deploy/prod-migrate.sh`가 서버에 `deploy/migrate-ec2.sh`를 `ssh <호스트> bash -s -- <명령> < migrate-ec2.sh`로 보냅니다(릴리스 tar에는 `deploy/`가 없습니다). 서버 스크립트는 다음 순서로 동작합니다.

1. 배포와 같은 잠금(`~/.melo-deploy.lock`)을 잡습니다. 배포가 진행 중이면 바로 중단합니다.
2. `current` 링크를 한 번 풀어 그 릴리스를 끝까지 씁니다. cwd는 `<릴리스>/apps/backend`(datasource의 `dist/**` 경로가 cwd 기준), `.env`는 `DOTENV_CONFIG_PATH=shared/.env`로 datasource의 `dotenv/config`에 알려 줍니다. 셸에 `DB_*` 변수(`DB_TYPE`·`DB_SSL*` 포함)가 있으면 dotenv가 그 값을 우선하므로 지우고 실행합니다.
3. 릴리스 경로·커밋과 대상 DB(`<DB_TYPE> DB_NAME @ DB_HOST:DB_PORT (폴더 dist/<폴더>, 기록 테이블 <테이블>)`)를 출력합니다. `DB_PORT`가 없으면 DB 종류의 기본 포트(3306·5432)를 표시합니다. `DB_TYPE`이 `mysql`·`postgres`가 아니거나 릴리스에 그 폴더가 없으면 중단합니다. 다른 `.env` 값은 출력하지 않습니다.
4. `migration:show`로 상태를 읽습니다. 출력은 적용됨 `[X] <id> <이름>`, 미적용 `[ ] <이름>`입니다.

`run`과 `revert`는 로컬 터미널에서 확인을 받습니다(서버 쪽은 stdin이 스크립트라 입력을 받을 수 없습니다).

- `run`: show 결과와 적용 예정 목록을 보여 주고, 적용 예정 **개수**를 입력해야 진행합니다. 서버는 넘겨받은 개수·마지막 이름이 실행 직전 상태와 같을 때만 `migration:run`을 실행하고, 끝나면 상태를 다시 출력합니다. 확인과 실행 사이에 배포로 새 마이그레이션이 생기면 거부합니다.
- `revert`: 마지막으로 적용된 마이그레이션(id가 가장 큰 것) 하나를 보여 주고, `revert`를 입력해야 진행합니다. 그 마이그레이션의 `down()`이 실행됩니다. 여러 개를 되돌리려면 한 번에 하나씩 반복합니다.

### 배포와 마이그레이션 순서

마이그레이션 파일은 배포돼야 `current`에 생기므로 순서는 항상 **배포 → 마이그레이션**입니다. 그래서 배포 직후부터 마이그레이션을 실행할 때까지는 새 코드가 옛 스키마에서 돌고, 실패해서 이전 릴리스로 돌아가면 옛 코드가 새 스키마에서 돕니다. 한 번에 배포하는 코드는 마이그레이션 전후 스키마 **둘 다에서** 동작해야 합니다. TypeORM은 엔티티에 적힌 컬럼을 모두 SELECT하므로, 엔티티에 컬럼을 추가하는 코드가 마이그레이션보다 먼저 배포되면 그 엔티티를 읽는 API가 실패합니다.

- **추가(확장)**: ① 마이그레이션만 담은 PR(nullable이나 기본값이 있는 컬럼·새 테이블)을 배포 → `prod-migrate-run` ② 엔티티·코드가 새 컬럼을 쓰는 PR을 배포.
- **삭제(축소)**: ① 코드·엔티티가 그 컬럼을 쓰지 않게 바꾼 PR을 배포(NOT NULL이고 기본값이 없으면, INSERT가 실패하지 않게 먼저 nullable로 바꾸는 마이그레이션을 적용) ② 컬럼을 지우는 마이그레이션 PR을 배포 → `prod-migrate-run`.
- **이름·타입 변경**: 새 컬럼 추가 → 코드가 양쪽에 쓰고 데이터 복사 → 읽기를 새 컬럼으로 → 옛 컬럼 삭제. 각 단계가 위 두 경우 중 하나입니다.
- 스토어에 깔린 옛 앱이 같은 API를 부르므로, 스키마를 바꿔도 API 계약(루트 `CLAUDE.md`)은 그대로 둡니다.

### 되돌리기

- `revert`는 되돌릴 마이그레이션이 **들어 있는 릴리스가 `current`일 때만** 됩니다. typeorm은 DB의 마지막 기록을 현재 릴리스의 마이그레이션 폴더(`dist/migrations`, PostgreSQL은 `dist/migrations-postgres`)에서 찾고, 없으면 오류로 멈춥니다(다른 마이그레이션을 대신 되돌리지는 않습니다). 코드와 스키마를 함께 되돌릴 때는 `prod-migrate-revert`를 먼저 하고, 그다음 이전 릴리스로 링크를 바꿉니다("되돌리기" 절).
- 이전 릴리스가 `current`이면 `show`에는 그 릴리스에 있는 마이그레이션만 보입니다. DB에만 있는 더 새 마이그레이션은 목록에 나오지 않습니다.
- `migration:run`은 미적용분 전체를 한 트랜잭션으로 묶습니다(typeorm 기본값). PostgreSQL은 DDL도 트랜잭션 안에서 되돌려지므로 실패하면 전부 적용 전으로 돌아갑니다. 하지만 MySQL은 DDL(`CREATE`·`ALTER TABLE` 등)마다 자동 커밋하므로, 중간에 실패하면 **마지막 DDL까지 적용된 마이그레이션은 남고 그 뒤의 데이터 변경만 되돌려집니다.** 로컬 빈 DB에서 확인한 결과, 33개가 남았고 DDL 없이 데이터만 바꾸는 마이그레이션은 성공 로그가 찍혔는데도 되돌려졌습니다. 실패하면 스크립트가 출력하는 실행 뒤 상태를 기준으로 판단하고, 실패한 마이그레이션의 앞부분 DDL이 남았는지 실제 테이블을 확인해 손으로 정리합니다.

### 실행 전 RDS 스냅샷

`run`·`revert` 전에는 RDS 수동 스냅샷을 만들어 두기를 권장합니다(콘솔 → RDS → 데이터베이스 → 작업 → 스냅샷 생성). 컬럼·테이블 삭제, 데이터를 바꾸는 마이그레이션, `revert`(`down()`이 컬럼을 지우는 경우가 많음)는 스냅샷이 유일한 복구 수단이 될 수 있으므로 반드시 만듭니다. 스냅샷이 끝난(상태 available) 뒤에 실행합니다.

### 주의

- `show`도 기록 테이블(`migrations`, PostgreSQL은 `migrations_postgres`)이 없으면 만듭니다. 운영 PostgreSQL `melo` DB에는 전환 때 baseline을 적용해 `migrations_postgres`가 이미 있어서 바뀌는 것은 없습니다.
- 부트스트랩 릴리스(전환 절차 4)가 `current`인 동안에는 `~/menu-ranker`의 빌드로 실행됩니다. 이 저장소의 첫 배포 뒤에 실행합니다.
- typeorm CLI는 엔티티를 모두 불러오는 Node 프로세스 하나입니다. 로컬에서 `show`의 최대 메모리는 약 85MB였고, 배포 직후 가용 메모리(약 430MB) 안에서 돕니다.

| 메시지 | 원인 |
|---|---|
| 배포나 다른 마이그레이션이 진행 중입니다 | 배포가 잠금을 잡고 있음. 배포가 끝난 뒤 다시 실행 |
| 확인한 뒤 상태가 바뀌었습니다 | 확인과 실행 사이에 배포 등으로 상태가 바뀜. 다시 실행해 새 목록을 확인 |
| migration:show가 실패했습니다 | DB 접속 실패 등. 출력된 typeorm 오류를 확인(`shared/.env`의 DB 설정, RDS 보안 그룹) |
| 릴리스에 typeorm CLI가 없습니다 | 운영 의존성에 typeorm이 없는 릴리스. `pack-release.sh`·`package.json` 확인 |

## GitHub 설정

| 종류 | 이름 | 용도 |
|---|---|---|
| Secret | `EC2_HOST` | EC2 접속 호스트(탄력적 IP) |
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
  그 릴리스의 마이그레이션을 이미 적용했고 스키마도 되돌려야 하면, 링크를 바꾸기 **전에** `make prod-migrate-revert`를 합니다(이전 릴리스에는 그 마이그레이션 파일이 없어 되돌릴 수 없습니다. "DB 마이그레이션 > 되돌리기").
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
