# MELO

식단·영양 관리 앱 MELO의 모노레포. 백엔드(NestJS), 웹(React + Vite), 모바일 앱(Expo React Native)을 한 저장소에서 다룬다.

> 합치는 중이다. 운영 배포는 이 저장소에서 나간다(백엔드 EC2, 웹 Vercel, 앱 EAS. 아래 "배포"). 기존 저장소(백엔드 `3hyeonS/menu-ranker`, 프론트 `ihyeeun/melo`)에는 push하지 않고, 그 체크아웃에서 EAS 명령도 실행하지 않는다. 진행 상황은 열린 `plan:` 이슈를 본다.

## 구조

```
apps/backend/        백엔드(NestJS 10, TypeORM(운영 PostgreSQL, DB_TYPE=mysql도 지원), Gemini). menu-ranker 기록 보존 이동
apps/web/            웹(React 19 + Vite, Vercel). 앱 WebView가 띄운다 ← ihyeeun/melo frontend_web/에서 이동
apps/mobile/         모바일 앱(Expo SDK 54, EAS)                     ← ihyeeun/melo frontend_app/에서 이동
packages/api-types/  백엔드 Swagger에서 생성한 API 타입(make generate)
.claude/             Claude Code 하네스(훅·스킬·권한)
.github/             CI(workflows/ci.yml → make check + 날짜 통합 테스트(MySQL·PostgreSQL)), 백엔드 배포(workflows/deploy.yml), 앱 출시 빌드(workflows/mobile-release.yml), PR 템플릿
.vscode/             에디터 설정(저장 시 eslint 자동 수정)
docs/                에이전트 작업 흐름, 핵심 범위
CLAUDE.md            에이전트 공통 규칙(앱별 규칙은 apps/*/CLAUDE.md)
Makefile             명령 모음(make help). 하네스 공통 타깃은 Makefile.harness
```

## 준비

| 도구 | 버전 | 확인 |
|---|---|---|
| Node | `.nvmrc`(20.20.1) | `node --version` |
| npm | Node 20에 딸린 버전(10.x) | `npm --version` |
| python3 | 3.9 이상(훅 테스트) | `python3 --version` |
| git | 2.28 이상 | `git --version` |
| GNU make | 3.81 이상 | `make --version` |
| gh | 로그인 | `gh auth status` |
| MySQL 8 | 로컬 서버(백엔드를 띄울 때만) | `mysql -e 'SELECT VERSION()'` |
| PostgreSQL 16 | 로컬 서버(`DB_TYPE=postgres`로 띄울 때만) | `psql -h 127.0.0.1 -d postgres -c 'SELECT version()'` |
| Claude Code, Orca | — | `claude --version`, `orca --version` |

```sh
make setup       # 루트에서 npm ci 한 번으로 세 앱 의존성 설치
make check       # 설치가 맞는지 확인(아래 검사 전체)
```

세 앱과 `packages/api-types`는 루트 `package.json`의 **npm workspaces**로 묶여 있다. 잠금 파일은 루트 `package-lock.json` 하나뿐이고, 앱 폴더에서 `npm install`을 따로 돌리지 않는다. 의존성을 추가할 때는 루트에서 `npm install --install-strategy=nested <패키지> -w <workspace>`를 쓴다. 의존성은 지금처럼 각 workspace의 `node_modules`(`apps/<앱>/node_modules`, `packages/<패키지>/node_modules`)에 설치되고, 루트 `node_modules`에는 workspace 링크만 생긴다(앱 `react@19.1.0`과 웹 `react@19.2.8`이 섞이지 않는다). `--install-strategy=nested`를 빼면 npm이 새 의존성을 루트로 올리면서 다른 앱 폴더의 더 오래된 같은 패키지를 지워, 그 앱이 쓰는 버전이 바뀔 수 있다.

## 명령

`make help`가 전체 목록이다. 앱별 명령은 루트에서 `npm run <스크립트> -w apps/<앱>`으로도 부를 수 있다.

```sh
make dev-env         # 이 worktree의 이슈 번호·포트·DB 이름
make check           # PR 전 전체 검사(CI와 같음)
make generate        # API 타입 생성(백엔드 Swagger → packages/api-types). 컨트롤러·DTO를 바꾸면 실행 후 커밋
make generate-check  # 커밋된 API 타입이 최신인지 검사(make check 맨 앞)
make backend-deps-check   # 루트 package.json overrides가 package-lock.json에 반영돼 있는지 검사(npm dedupe 금지, apps/backend/CLAUDE.md)
make api-types-typecheck  # packages/api-types 보조 타입 검사
make backend-test    # 백엔드 단위 테스트(jest --runInBand)
make backend-build   # 백엔드 빌드(apps/backend/dist)
make backend-lint    # 백엔드 lint 검사만(--fix 없음, make check에 포함)
make backend-db-test # 백엔드 날짜 통합 테스트(실제 로컬 DB, DB_TYPE=postgres면 PostgreSQL. 이 이슈 DB를 지우고 다시 만듦. make check 밖, CI는 별도 job)
make db-transfer-pg-schema / db-transfer / db-transfer-verify  # 로컬 MySQL ↔ PostgreSQL 데이터 이전·검증(PostgreSQL 전환, apps/backend/docs/postgres-cutover.md)
make backend-deploy-test  # 백엔드 배포 스크립트 테스트(가짜 pm2·curl)
make backend-migrate-test # 운영 마이그레이션 스크립트 테스트(가짜 typeorm CLI·ssh)
make web-build       # 웹 tsc -b + vite build(apps/web/dist)
make web-typecheck   # 웹 타입 검사만
make web-lint        # 웹 eslint
make web-deploy-test # 웹 배포 판정 스크립트 테스트(Vercel ignoreCommand, make check에 포함)
make mobile-typecheck  # 앱 tsc --noEmit
make mobile-lint     # 앱 expo lint
make mobile-release-test  # 앱 출시 빌드 판정 스크립트 테스트(version 비교, make check에 포함)
make hooks-test      # Claude Code 훅 테스트
make issue-read N=19 # 이슈 본문+댓글 읽기(gh issue view --comments가 실패하는 gh 버전 대체)
make pr-read N=16    # PR 본문+댓글+리뷰+코드 댓글 읽기
```

`apps/backend`의 `npm run lint`는 `--fix`로 파일을 고친다. 검사만 할 때는 `make backend-lint`를 쓴다.

## 로컬 실행

개발 서버는 이슈별 포트로 띄운다(병렬 worktree끼리 겹치지 않게, 아래 "병렬 작업 포트·DB"). 개발 서버 타깃은 설치하지 않으므로 처음과 `git pull`로 lock이 바뀐 뒤에는 `make setup`을 먼저 돌린다.

```sh
make backend-dev   # 백엔드(nest --watch), PORT=API_PORT
make web-dev       # 웹(vite), WEB_PORT
make mobile-dev    # 앱(expo start), Metro METRO_PORT
```

- 각 앱 폴더에 `.env`가 있어야 한다(커밋하지 않는다). 변수 목록은 앱별 `.env.example`(`apps/backend`, `apps/web`, `apps/mobile`)이다.
- 백엔드는 `dotenv.config({ override: true })`라서 `.env` 값이 셸 환경변수보다 우선한다. `.env`에 `PORT`를 넣으면 `make backend-dev`의 포트가 무시되니 넣지 않는다.
- 웹·앱이 이 worktree의 백엔드를 부르게 하려면 `apps/web/.env`의 `VITE_API_BASE_URL`, `apps/mobile/.env`의 `EXPO_PUBLIC_API_BASE_URL`·`EXPO_PUBLIC_WEB_APP_URL`을 이슈별 포트로 맞춘다.

### 로컬 DB

주 DB는 `DB_TYPE=mysql|postgres`(기본 `mysql`)로 고른다. 운영은 2026-12-12부터 PostgreSQL이다(#13). 로컬 기본값은 아직 `mysql`이고, MySQL 지원은 운영 관찰이 끝난 뒤 따로 정리한다. 각자 PC의 DB 서버 하나를 모든 worktree가 함께 쓰고, 이슈마다 DB(`melo_dev_N`)만 나눈다. 서버는 직접 띄운다. make는 DB 만들기·지우기만 한다. 아래 make 타깃은 `DB_TYPE=postgres`를 붙이면 PostgreSQL을 쓴다.

```sh
make db-create     # 이 이슈의 DB(make dev-env의 DB_NAME) 만들기
make backend-env   # worktree에서: 메인 체크아웃 .env를 복사하고 DB 접속 값만 로컬 DB로 바꿈
make db-migrate    # 로컬 DB에 TypeORM 마이그레이션 실행(.env의 DB_HOST가 로컬이 아니거나 DB_TYPE이 다르면 거부)
make db-drop       # 이 이슈의 DB 지우기(MySQL·PostgreSQL 둘 다, PostgreSQL은 남은 연결을 끊고 지움. 머지 후 정리의 make issue-clean ISSUE=N이 부른다)

# PostgreSQL로 처음부터
make db-create DB_TYPE=postgres && make backend-env DB_TYPE=postgres && make db-migrate DB_TYPE=postgres
```

- 테이블은 마이그레이션으로만 만들어진다(`synchronize: false`). MySQL은 `apps/backend/src/migrations`(기록 테이블 `migrations`), PostgreSQL은 `apps/backend/src/migrations-postgres`(baseline 하나에서 시작, 기록 테이블 `migrations_postgres`)다. `authority`·`sign_with` 시드와 메뉴 데이터는 마이그레이션에 없다(`apps/backend/CLAUDE.md` "데이터·스키마 메모").
- 접속 위치는 `LOCAL_DB_HOST`(기본 127.0.0.1)·`LOCAL_DB_PORT`(기본 MySQL 3306, PostgreSQL 5432)로 바꿀 수 있다(예: `make db-create LOCAL_DB_PORT=3307`). `db-drop`은 두 서버를 모두 보므로 `LOCAL_MYSQL_PORT`·`LOCAL_PG_PORT`로 따로 바꾼다.
- 운영 DB에는 이 타깃들을 쓰지 않는다. 운영 DB 작업은 메인 체크아웃에서 사용자가 한다(`CLAUDE.md`).

#### MySQL(기본)

MySQL 8 서버(Linux·WSL은 apt `mysql-server`, macOS는 Docker Desktop이나 Homebrew).

1. 로컬 MySQL에 개발용 계정을 만들고 `melo_dev_`로 시작하는 DB에만 권한을 준다(Linux·WSL은 `sudo mysql`로 접속).

   ```sql
   CREATE USER 'melo'@'localhost' IDENTIFIED BY '<비밀번호>';
   GRANT ALL ON `melo\_dev\_%`.* TO 'melo'@'localhost';
   ```
2. 같은 계정을 `~/.my.cnf`에 적는다(`[client]` 아래 `user`·`password`, `chmod 600`). `mysql` CLI가 자동으로 읽으므로 make에 비밀번호를 넘기지 않는다.
3. 메인 체크아웃 `apps/backend/.env`의 `DB_USERNAME`·`DB_PASSWORD`도 같은 계정으로 둔다. `make backend-env`는 이 두 값을 그대로 복사하고 `DB_TYPE`·`DB_HOST`·`DB_PORT`·`DB_NAME`만 바꾼다. 메인 `.env`가 로컬이 아닌 DB를 가리켜 계정을 바꿀 수 없으면, `make backend-env` 뒤 worktree `apps/backend/.env`의 두 값을 로컬 계정으로 직접 고친다.

#### PostgreSQL

PostgreSQL 16 서버(Linux·WSL은 apt `postgresql`, macOS는 Docker Desktop이나 Homebrew). `citext`(대소문자 무시 문자열)·`pg_trgm`(메뉴 검색 인덱스) 확장을 마이그레이션이 켠다(apt는 `postgresql-contrib`에 들어 있다).

1. OS 사용자 이름과 같은 role을 DB 생성 권한(`CREATEDB`)과 비밀번호로 만든다. 이슈 DB는 이 role이 만들어 주인이 되므로 따로 권한을 주지 않는다.

   ```sh
   sudo -u postgres createuser --createdb --pwprompt "$(id -un)"
   ```
2. 비밀번호를 `~/.pgpass`에 적는다(`127.0.0.1:5432:*:<OS 사용자>:<비밀번호>`, `chmod 600`). `psql`과 백엔드(pg 드라이버)가 자동으로 읽으므로 make·`.env`에 비밀번호를 넣지 않는다.
3. `make backend-env DB_TYPE=postgres`는 `DB_USERNAME`을 OS 사용자 이름으로, `DB_PASSWORD`를 빈 값(→ `~/.pgpass`)으로 쓰고 `DB_SSL*`을 뺀다.

- 연결마다 세션 시간대를 `UTC`로 고정한다(`apps/backend/src/config/typeorm.config.ts`). 로컬 서버 시간대가 KST여도 `now()` 기본값이 MySQL 운영과 같은 값이 된다.
- 벡터 검색 DB(`VECTOR_DB_*`)는 따로 설정한다. 같은 서버·같은 DB를 가리켜도 된다(테이블 `menu_vector_index`만 쓰고 주 DB 마이그레이션과 겹치지 않는다).

### 날짜 통합 테스트(실제 DB)

`make backend-db-test`는 로컬 DB에 붙어 날짜가 "입력 → DB 원시 값 → API 응답"으로 어떻게 바뀌는지 검사한다(`apps/backend/test/db/`). `DB_TYPE=postgres`를 붙이면 같은 테스트를 PostgreSQL에서 돌린다. 두 DB에서 기대값이 같다는 것이 PostgreSQL 이전(#80)에서 동작이 같다는 근거다. 메뉴 검색의 결과·순서와 PostgreSQL 검색 인덱스 사용 여부도 함께 검사한다.

- 실행할 때마다 이 이슈의 DB(`DB_NAME`)를 **지우고 다시 만든 뒤** 마이그레이션을 적용한다. 개발 데이터가 있으면 사라진다.
- 호스트가 `127.0.0.1`·`localhost`이고 DB 이름이 `melo_dev_<번호>`일 때만 돈다. 메인 체크아웃 개발 DB `melo_dev_0`(main·이슈 번호 없는 브랜치)은 CI에서만 허용하므로 이슈 브랜치 worktree에서 실행한다. 계정은 `DB_TEST_USERNAME`·`DB_TEST_PASSWORD` 환경변수, 없으면 MySQL은 `~/.my.cnf`의 `[client]`, PostgreSQL은 OS 사용자 이름 + `~/.pgpass`를 쓴다. 앱의 `.env`·`DB_*`는 읽지 않는다.
- Node는 `TZ=UTC`, DB 세션은 MySQL `time_zone='+00:00'`·PostgreSQL `TimeZone='UTC'`로 고정한다(운영 서버 UTC에 맞춤). 로컬 서버 시간대가 KST여도 결과가 같다.
- 스키마 스냅샷(`test/db/__snapshots__/`)은 DB마다 따로 있고, 지금 DB가 아닌 쪽은 건너뛴다.
- `make check`에는 들어 있지 않다. CI는 별도 job(`db-test`, MySQL 8.4·PostgreSQL 16 service 컨테이너 matrix)으로 두 DB 모두 돌린다.

## 병렬 작업 포트·DB

브랜치 이름의 이슈 번호(`feat/#12-x` → 12)로 로컬 자원을 나눈다. `main`은 기본값.

| 자원 | main | 이슈 N |
|---|---|---|
| 백엔드 API | 3000 | 13000+N |
| 웹(Vite) | 5173 | 15000+N |
| Metro(Expo) | 8081 | 18000+N |
| 로컬 DB(MySQL·PostgreSQL) | `melo_dev_0` | `melo_dev_N` |

## 배포

세 앱 모두 이 저장소에서 배포한다. 앱은 이 저장소에서의 첫 EAS 빌드를 아직 확인하지 않았다(아래 표의 조건이 갖춰진 뒤). 배포 경로는 다음과 같다.

| 앱 | 방식 | 상태 |
|---|---|---|
| 백엔드 | `.github/workflows/deploy.yml`: `main` push 중 `apps/backend/**` 등 백엔드 관련 경로가 바뀌면 Actions가 테스트·빌드하고, `dist`와 백엔드 운영 의존성을 tar로 EC2에 보낸다. 서버는 새 릴리스 폴더에 풀어 링크를 바꾸고 `pm2 restart` → `/health`를 확인하며, 실패하면 이전 릴리스로 되돌린다 | 저장소 변수 `DEPLOY_ENABLED=true`일 때만 돈다. 지금은 켜져 있다 |
| 웹 | Vercel: `main`에 웹 관련 경로(`apps/web`·`packages/api-types`·루트 `package.json`·`package-lock.json`, `.md` 제외)가 바뀐 머지만 운영 배포한다. PR·브랜치 미리보기 배포는 하지 않는다(`apps/web/vercel.json`의 `ignoreCommand` → `apps/web/scripts/vercel-ignore-build.sh`). 되돌리기와 대시보드 전제는 `apps/web/CLAUDE.md` | 이 저장소에 연결됨. 건너뛴 배포는 Vercel 목록에 `Canceled`로 남는다 |
| 앱 | `.github/workflows/mobile-release.yml`: `apps/mobile/app.config.ts`의 `version`을 올린 머지만 EAS production 빌드. iOS는 TestFlight까지 자동 제출, Android는 `.aab`를 만든다. App Store 심사 제출·Play Console 업로드·OTA 업데이트(`npm run update:production -w apps/mobile`)는 사람이 한다. 절차·실패 시 복구는 `apps/mobile/CLAUDE.md` "출시 빌드" | `EXPO_TOKEN`(GitHub environment `mobile-release` 또는 저장소 secret)과 EAS에 등록한 App Store Connect API 키가 있어야 돈다 |

```sh
make backend-release       # 배포와 같은 tar를 로컬에 만든다(apps/backend/release/, 서버에 보내지 않음)
make backend-deploy-test   # 서버 배포 스크립트 테스트(make check에 포함)
```

서버 폴더 구조, Secrets, 처음 전환하는 절차, 되돌리는 방법은 `apps/backend/docs/deployment.md`에 있다.

### 운영 DB 마이그레이션

배포와 분리해 메인 체크아웃에서 실행한다(`run`·`revert`는 사용자 승인 후). 운영 서버 `current` 릴리스의 컴파일된 JS로 돌고, `run`·`revert`는 대상 목록을 보여 준 뒤 터미널에서 확인을 받는다. 배포와의 순서, 되돌리기, RDS 스냅샷은 `apps/backend/docs/deployment.md` "DB 마이그레이션".

```sh
make prod-migrate-show     # 적용 상태 보기(스키마·데이터를 바꾸지 않음)
make prod-migrate-run      # 미적용 마이그레이션 적용(적용 예정 개수를 입력해야 진행)
make prod-migrate-revert   # 마지막 1개 되돌리기(revert를 입력해야 진행)
make backend-migrate-test  # 위 스크립트 테스트(가짜 typeorm CLI·ssh, make check에 포함)
```

SSH 호스트는 `PROD_SSH_HOST`(기본 `melo-prod`)다. 각자 `~/.ssh/config`에 별칭을 만들어 둔다(키 파일은 저장소에 두지 않는다).

```
Host melo-prod
  HostName <EC2 탄력적 IP>   # 2026-12-12부터 고정 IP(#18). 옛 자동 할당 IP는 더 이상 쓰지 않는다
  User ubuntu
  IdentityFile ~/.ssh/<EC2 접속 키>
```

### PostgreSQL 전환(MySQL → PostgreSQL)

운영 주 DB를 RDS MySQL에서 RDS PostgreSQL(`melo-vector` 인스턴스의 `melo` DB)로 옮긴 절차(2026-12-12 전환, 쓰기 중단 약 9분 30초, 결과는 #13)와 되돌리기는 `apps/backend/docs/postgres-cutover.md`에 있다(메인 체크아웃에서, 단계마다 사용자 승인). EC2에서는 `mysqldump`·`psql`만 돌리고, 행 이전과 검증은 노트북의 로컬 DB 사이에서 한다.

```sh
make db-transfer-pg-schema TRANSFER_PG_DB=<이름>    # 로컬 PostgreSQL에 DB를 만들고 마이그레이션만 적용(.env 안 씀)
make db-transfer TRANSFER_MYSQL_DB=<이름> TRANSFER_PG_DB=<이름>          # 로컬 MySQL → 로컬 PostgreSQL(TRANSFER_FROM=postgres면 반대)
make db-transfer-verify TRANSFER_MYSQL_DB=<이름> TRANSFER_PG_DB=<이름>   # 행 수·합계·전체 행 해시·날짜 표본·시퀀스 비교
```

DB 이름 기본값은 이 이슈의 DB(`melo_dev_N`)다. 다른 이름을 쓸 때도 로컬 MySQL 계정 권한(`melo\_dev\_%`) 때문에 `melo_dev_`로 시작한다(예: `melo_dev_cutover`). 스크립트는 `127.0.0.1`·`localhost`에만 붙고, 출력에는 행 값을 넣지 않는다.

## 작업 방식

이슈 → `<타입>/#<이슈번호>-<설명>` 브랜치 → PR(`Closes #N`) → merge commit 머지. `main`에는 PR로만 들어간다: GitHub ruleset `main 보호`가 직접 push·강제 push·삭제를 막고, CI(`make check`, 두 DB 통합 테스트) 통과를 머지 조건으로 건다(승인 수 0, merge commit만). 세션은 메인 / 계획별 오케스트레이터 / 이슈별 작업자 3단으로 나눈다(`docs/agent-workflow.md`, `CLAUDE.md`).

## 환경변수

앱별 `.env.example`이 기준이다(`apps/backend/.env.example`, `apps/web/.env.example`, `apps/mobile/.env.example`). 웹의 `SENTRY_AUTH_TOKEN`은 빌드 때 Sentry 소스맵 업로드에만 쓰는 비밀값이다(`VITE_`가 아니라 번들에 들어가지 않는다). `.env` 파일은 커밋하지 않는다. 비밀값은 GitHub Secrets·EAS·Vercel 환경변수에 둔다.
