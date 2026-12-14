# MELO 개발 명령 모음. `make help`로 목록을 본다.
# CI(.github/workflows/ci.yml)도 `make check`를 호출하므로 로컬과 CI 검사가 같다.
#
# 세 앱(apps/backend·web·mobile)은 루트 package.json의 npm workspaces로 묶여 있다. 설치는 루트 package-lock.json 하나로
# `make setup`(npm ci), 앱별 명령은 `npm <명령> -w apps/<앱>`으로 부른다.
# API 타입: 백엔드 컨트롤러·DTO의 Swagger 데코레이터가 원본이다. `make generate`가 packages/api-types를 다시 만들고,
# `make generate-check`(CHECK_TARGETS 맨 앞)가 커밋된 생성물이 최신인지 검사한다.

# 이름:기본포트:이슈별 기준포트 → API_PORT, WEB_PORT, METRO_PORT. 예) 브랜치 feat/#12-x → 13012, 15012, 18012
#   API   = 백엔드(NestJS, apps/backend). 기본 3000은 백엔드 PORT 기본값
#   WEB   = 웹(Vite, apps/web). 앱 WebView가 이 주소를 띄운다
#   METRO = 앱 번들러 개발 서버(Expo/Metro, apps/mobile)
HARNESS_PORTS       := API:3000:13000 WEB:5173:15000 METRO:8081:18000
# 로컬 DB 이름 → melo_dev_<이슈번호> (DB_NAME, MySQL·PostgreSQL 공통)
DEV_DB_PREFIX       := melo
# 생성물 위치. generate-check가 make generate 후 이 경로에 git 변경(커밋 안 한 수정·새 파일 포함)이 있으면 실패한다.
# 그래서 생성물을 커밋한 뒤에 make check를 돌린다. 폴더 전체가 아니라 생성 파일만 적는다
# (손으로 쓰는 src/index.ts·README를 고치는 중에 generate-check가 실패하지 않게). *.gen.ts는 새 생성 파일도 잡는다.
GENERATED_PATHS     := packages/api-types/openapi.json packages/api-types/src/*.gen.ts
# web-build는 tsc -b(web-typecheck)를 포함한다
CHECK_TARGETS       := generate-check backend-deps-check api-types-typecheck backend-lint backend-test backend-build backend-deploy-test backend-migrate-test web-build web-lint web-deploy-test mobile-typecheck mobile-lint mobile-release-test
ISSUE_CLEAN_TARGETS := db-drop
.DEFAULT_GOAL := help
include Makefile.harness

# ---- 설치(루트 npm workspaces) ----
# 루트 package-lock.json 하나로 세 앱을 함께 설치한다. 의존성은 각 앱의 apps/<앱>/node_modules에 들어가고
# 루트 node_modules에는 앱 링크(menu-ranker, frontend_web, frontend_app)만 생긴다(#3 결정: 앱별 lock을 합쳐 버전을 그대로 유지).
# npm ci가 끝나면 node_modules/.package-lock.json이 생긴다. lock이 그보다 새로울 때만 다시 설치한다.
# 파일 시각만 비교하므로 node_modules가 꼬였으면 `make -B install`로 강제 재설치한다.
node_modules/.package-lock.json: package-lock.json
	npm ci
	@touch $@

.PHONY: setup install
# 개발 서버 타깃(*-dev)은 install에 의존하지 않는다. 터미널 여러 개에서 동시에 띄우면 lock이 바뀐 직후 npm ci가
# 같은 폴더에서 겹쳐 돌기 때문이다. pull 뒤에는 make setup을 먼저 한 번 돌린다.
setup: install ## 처음 준비: 루트 npm ci(세 앱 의존성 설치). 로컬 DB는 README "로컬 DB"
install: node_modules/.package-lock.json ## 의존성 설치(lock이 바뀌었을 때만 npm ci)

# ---- 백엔드(apps/backend, NestJS) ----
# 배포 workflow(.github/workflows/deploy.yml)도 배포 전에 backend-test → backend-build를 돈다.
BACKEND := apps/backend
# 로컬에서 배포 tar를 만들어 볼 때의 출력 경로(git 제외). 배포 workflow는 $RUNNER_TEMP에 만든다.
BACKEND_RELEASE ?= $(BACKEND)/release/melo-backend.tar.gz

.PHONY: backend-test backend-build backend-lint backend-dev backend-release backend-deploy-test backend-migrate-test backend-deps-check
# 루트 package.json overrides(NestJS 10이 고정한 하위 패키지의 취약점 수정 버전, #25)가 lock에 남아 있는지 본다.
# npm 10.8.2는 workspaces에서 `npm dedupe` 등으로 lock을 다시 풀면 이 노드를 원래 버전으로 되돌린다. lock만 읽고 설치는 필요 없다.
backend-deps-check: ## 루트 overrides 버전이 package-lock.json에 반영돼 있는지 검사
	node $(BACKEND)/scripts/check-lock-overrides.js

backend-test: install ## 백엔드 단위 테스트(jest --runInBand)
	npm test -w $(BACKEND) -- --runInBand

backend-build: install ## 백엔드 빌드(nest build → apps/backend/dist)
	npm run build -w $(BACKEND)

# package.json의 lint는 --fix로 파일을 고치므로 검사용으로 --fix 없이 직접 부른다. CHECK_TARGETS에 포함(#74).
backend-lint: install ## 백엔드 lint 검사만(--fix 없음, make check에 포함)
	npm exec -w $(BACKEND) -- eslint "{src,apps,libs,test}/**/*.ts"

# PORT는 .env에 없어서 여기서 넘긴 값이 쓰인다. DB 등 나머지는 apps/backend/.env(dotenv override)를 따른다.
backend-dev: ## 백엔드 개발 서버(nest --watch, 포트 API_PORT)
	PORT=$(API_PORT) npm run start:dev -w $(BACKEND)

# 배포 workflow와 같은 스크립트로 tar를 만든다(dist + 백엔드 운영 의존성). 임시 폴더에서 설치하므로 node_modules는 그대로다.
backend-release: backend-build ## 배포 tar 만들기(apps/backend/release/, 서버에 보내지 않음)
	bash $(BACKEND)/deploy/pack-release.sh $(BACKEND_RELEASE)

# 서버 배포 스크립트(deploy-ec2.sh)를 가짜 pm2·curl로 검사한다. 운영 서버에 접속하지 않는다.
# flock·GNU coreutils가 없는 macOS에서는 건너뛰고 CI(Linux)에서는 반드시 돈다.
backend-deploy-test: ## 배포 스크립트 테스트(성공·되돌림·잠금·인자 검사)
	bash $(BACKEND)/deploy/test-deploy-ec2.sh

# 운영 마이그레이션 스크립트(migrate-ec2.sh·prod-migrate.sh)를 가짜 typeorm CLI·ssh로 검사한다. DB·서버에 접속하지 않는다.
backend-migrate-test: install ## 운영 마이그레이션 스크립트 테스트(show·run·revert·재확인·잠금)
	bash $(BACKEND)/deploy/test-migrate-ec2.sh

# ---- 운영 DB 마이그레이션(운영 서버 current 릴리스의 컴파일된 JS로 실행, #7 결정) ----
# 메인 체크아웃에서 사용자가 실행한다. run·revert는 show 결과를 보여 주고 터미널에서 확인을 받는다.
# 절차·배포 순서는 apps/backend/docs/deployment.md "DB 마이그레이션". 호스트는 ~/.ssh/config 별칭(README).
PROD_SSH_HOST ?= melo-prod

.PHONY: prod-migrate-show prod-migrate-run prod-migrate-revert
prod-migrate-show: ## 운영 DB 마이그레이션 적용 상태 보기(스키마·데이터 변경 없음, PROD_SSH_HOST)
	PROD_SSH_HOST=$(PROD_SSH_HOST) bash $(BACKEND)/deploy/prod-migrate.sh show

prod-migrate-run: ## 운영 DB 미적용 마이그레이션 적용(목록 확인 후 개수 입력, 사용자 승인 후)
	PROD_SSH_HOST=$(PROD_SSH_HOST) bash $(BACKEND)/deploy/prod-migrate.sh run

prod-migrate-revert: ## 운영 DB 마지막 마이그레이션 1개 되돌리기(확인 후 revert 입력, 사용자 승인 후)
	PROD_SSH_HOST=$(PROD_SSH_HOST) bash $(BACKEND)/deploy/prod-migrate.sh revert

# ---- API 타입(packages/api-types) ----
# 1) 백엔드 scripts/generate-openapi.ts: 서버를 띄우지 않고(Nest preview 모드, DB·외부 연결 없음) Swagger 문서를
#    키 정렬해 packages/api-types/openapi.json에 쓴다. 2) openapi-typescript가 그 문서로 src/schema.gen.ts를 만든다.
# 생성물은 직접 고치지 않는다(훅이 막는다). 컨트롤러·DTO·Swagger 데코레이터를 바꾸면 make generate 후 생성물을 커밋한다.
API_TYPES := packages/api-types

.PHONY: generate api-types-typecheck
generate: install ## API 타입 생성(백엔드 Swagger → openapi.json → schema.gen.ts)
	npm run openapi:generate -w $(BACKEND)
	npm run generate -w $(API_TYPES)

api-types-typecheck: install ## API 타입 패키지 타입 검사(보조 타입 src/index.ts + test/*.check.ts)
	npm run typecheck -w $(API_TYPES)

# ---- 웹(apps/web, React + Vite) ----
WEB := apps/web

.PHONY: web-typecheck web-lint web-build web-dev web-deploy-test
web-typecheck: install ## 웹 타입 검사만(tsc -b, 산출물 없음)
	npm exec -w $(WEB) -- tsc -b

web-lint: install ## 웹 lint(eslint .)
	npm run lint -w $(WEB)

# tsc -b && vite build. SENTRY_AUTH_TOKEN이 없으면 Sentry 소스맵 업로드만 건너뛴다.
web-build: install ## 웹 빌드(tsc -b && vite build → apps/web/dist)
	npm run build -w $(WEB)

web-dev: ## 웹 개발 서버(vite, 포트 WEB_PORT)
	npm run dev -w $(WEB) -- --port $(WEB_PORT) --strictPort

# Vercel 배포 판정 스크립트(vercel.json의 ignoreCommand)를 임시 git 저장소로 검사한다. Vercel에 접속하지 않는다(#103).
web-deploy-test: ## 웹 배포 판정 스크립트 테스트(main의 웹 관련 변경만 배포, 미리보기 건너뜀)
	bash $(WEB)/scripts/test-vercel-ignore-build.sh

# ---- 앱(apps/mobile, Expo) ----
# Expo SDK 54는 npm workspaces를 자동으로 인식한다(Metro가 루트까지 감시). 의존성은 apps/mobile/node_modules에 있다.
MOBILE := apps/mobile

.PHONY: mobile-typecheck mobile-lint mobile-dev mobile-release-test
mobile-typecheck: install ## 앱 타입 검사(tsc --noEmit)
	npm exec -w $(MOBILE) -- tsc --noEmit

mobile-lint: install ## 앱 lint(expo lint)
	npm run lint -w $(MOBILE)

mobile-dev: ## 앱 개발 서버(expo start, Metro 포트 METRO_PORT)
	npm run start -w $(MOBILE) -- --port $(METRO_PORT)

# 출시 빌드 판정 스크립트(.github/workflows/mobile-release.yml이 부름)를 임시 git 저장소로 검사한다. EAS에 접속하지 않는다(#104).
mobile-release-test: ## 앱 출시 빌드 판정 스크립트 테스트(app.config.ts version을 올린 머지만 스토어 빌드)
	bash $(MOBILE)/scripts/test-release-version.sh

# ---- 로컬 DB(이슈별 DB melo_dev_N, MySQL 또는 PostgreSQL) ----
# 각자 PC의 DB 서버 하나를 모든 worktree가 함께 쓰고, 이슈마다 DB만 나눈다(#3 결정). 서버를 띄우는 타깃은 없다.
# DB 종류는 DB_TYPE=mysql|postgres(기본 mysql, #80). 예: make db-create DB_TYPE=postgres
# - MySQL: 계정은 ~/.my.cnf([client] user·password). mysql CLI가 자동으로 읽는다.
# - PostgreSQL: 계정은 OS 사용자 이름과 같은 role(CREATEDB), 비밀번호는 ~/.pgpass. psql과 앱(pg)이 자동으로 읽는다.
# 어느 쪽이든 저장소에는 비밀번호가 없다(README "로컬 DB").
DB_TYPE        ?= mysql
ifeq ($(filter $(DB_TYPE),mysql postgres),)
$(error DB_TYPE은 mysql 또는 postgres여야 합니다(받은 값: $(DB_TYPE)))
endif
MYSQL          ?= mysql
PSQL           ?= psql
LOCAL_DB_HOST  ?= 127.0.0.1
LOCAL_MYSQL_PORT ?= 3306
LOCAL_PG_PORT  ?= 5432
LOCAL_DB_PORT  ?= $(if $(filter postgres,$(DB_TYPE)),$(LOCAL_PG_PORT),$(LOCAL_MYSQL_PORT))
# 지금 DB_TYPE 서버는 LOCAL_DB_PORT(예: make db-create LOCAL_DB_PORT=3307), 다른 쪽 서버(db-drop만 씀)는 자기 기본 변수로 붙는다.
MYSQL_PORT      = $(if $(filter mysql,$(DB_TYPE)),$(LOCAL_DB_PORT),$(LOCAL_MYSQL_PORT))
PG_PORT         = $(if $(filter postgres,$(DB_TYPE)),$(LOCAL_DB_PORT),$(LOCAL_PG_PORT))
MYSQL_CMD       = $(MYSQL) -h $(LOCAL_DB_HOST) -P $(MYSQL_PORT)
# 관리용 DB(postgres)에 붙는다. -X: ~/.psqlrc 무시, -At: 값만 출력.
PSQL_CMD        = $(PSQL) -X -q -At -v ON_ERROR_STOP=1 -h $(LOCAL_DB_HOST) -p $(PG_PORT) -d postgres
BACKEND_ENV    := $(BACKEND)/.env
# 메인 체크아웃 경로(--git-common-dir의 부모). backend-env가 그곳의 .env를 원본으로 쓴다.
MAIN_CHECKOUT  := $(shell gc=$$(git rev-parse --git-common-dir 2>/dev/null) && cd "$$gc/.." && pwd -P)
BACKEND_ENV_SRC ?= $(MAIN_CHECKOUT)/$(BACKEND_ENV)

.PHONY: db-create db-drop db-migrate backend-env
db-create: ## 이 이슈의 로컬 DB(DB_NAME) 만들기(이미 있으면 그대로, DB_TYPE=mysql|postgres)
ifeq ($(DB_TYPE),postgres)
	@if [ "$$($(PSQL_CMD) -c "SELECT 1 FROM pg_database WHERE datname = '$(DB_NAME)'")" = 1 ]; then \
		echo "$(DB_NAME)이 이미 있습니다(PostgreSQL)"; \
	else echo "CREATE DATABASE $(DB_NAME) (PostgreSQL)"; $(PSQL_CMD) -c "CREATE DATABASE \"$(DB_NAME)\" ENCODING 'UTF8' TEMPLATE template0"; fi
else
	$(MYSQL_CMD) -e 'CREATE DATABASE IF NOT EXISTS `$(DB_NAME)` CHARACTER SET utf8mb4'
endif

# issue-clean(ISSUE_CLEAN_TARGETS)이 부른다. main(ISSUE=0)의 DB는 지우지 않는다.
# DB_TYPE과 상관없이 두 서버 모두에서 지운다(이슈 중에 두 DB를 다 썼을 수 있다).
# 서버에 접속할 수 없으면(서버·계정 없음) DB도 만들 수 없었으므로 경고만 하고 넘어가 머지 후 정리를 막지 않는다.
# PostgreSQL은 연결이 남아 있으면 DROP이 실패하므로(MySQL은 지운다) WITH (FORCE)로 그 이슈 DB의 연결을 끊고 지운다(PG 13+).
db-drop: ## 이 이슈의 로컬 DB 지우기(MySQL·PostgreSQL 둘 다. ISSUE=N, issue-clean이 부름)
	@[ "$(ISSUE)" != 0 ] || { echo "ISSUE=0($(PROTECTED_BRANCH))의 DB는 지우지 않습니다. ISSUE=N을 지정하세요" >&2; exit 1; }
	@if $(MYSQL_CMD) -e 'SELECT 1' >/dev/null 2>&1; then \
		echo "DROP DATABASE IF EXISTS $(DB_NAME) (MySQL)"; $(MYSQL_CMD) -e 'DROP DATABASE IF EXISTS `$(DB_NAME)`'; \
	else echo "로컬 MySQL에 접속할 수 없어 $(DB_NAME) 삭제를 건너뜁니다(~/.my.cnf 확인)" >&2; fi
	@if command -v $(PSQL) >/dev/null 2>&1 && $(PSQL_CMD) -c 'SELECT 1' >/dev/null 2>&1; then \
		echo "DROP DATABASE IF EXISTS $(DB_NAME) (PostgreSQL)"; $(PSQL_CMD) -c 'DROP DATABASE IF EXISTS "$(DB_NAME)" WITH (FORCE)'; \
	else echo "로컬 PostgreSQL에 접속할 수 없어 $(DB_NAME) 삭제를 건너뜁니다(role·~/.pgpass 확인)" >&2; fi

# 메인 체크아웃 apps/backend/.env를 복사하면서 DB 접속 값만 이 이슈의 로컬 DB로 바꾼다.
# 백엔드는 dotenv.config({ override: true })라 .env가 셸 환경변수보다 우선하므로 worktree마다 .env가 따로 있어야 한다.
# - mysql: DB_TYPE·DB_HOST·DB_PORT·DB_NAME을 바꾸고 DB_USERNAME·DB_PASSWORD는 원본 값(로컬 MySQL 계정과 같아야 한다)
# - postgres: 위에 더해 DB_USERNAME을 OS 사용자 이름으로, DB_PASSWORD를 빈 값(pg가 ~/.pgpass에서 찾는다)으로 바꾸고 DB_SSL*을 뺀다
backend-env: ## worktree용 apps/backend/.env 만들기(메인 .env 복사 + 로컬 DB로 교체, DB_TYPE=mysql|postgres, 값은 출력 안 함)
	@[ "$(IS_MAIN_CHECKOUT)" != yes ] || { echo "메인 체크아웃에서는 쓰지 않습니다(원본 .env를 직접 고칩니다)" >&2; exit 1; }
	@[ -f "$(BACKEND_ENV_SRC)" ] || { echo "원본 $(BACKEND_ENV_SRC)이 없습니다" >&2; exit 1; }
	@[ ! -e "$(BACKEND_ENV)" ] || { echo "$(BACKEND_ENV)이 이미 있습니다. 다시 만들려면 지운 뒤 실행하세요" >&2; exit 1; }
ifeq ($(DB_TYPE),postgres)
	@umask 077 && { grep -vE '^(DB_TYPE|DB_HOST|DB_PORT|DB_NAME|DB_USERNAME|DB_PASSWORD|DB_SSL[A-Z_]*)=' "$(BACKEND_ENV_SRC)"; \
		printf 'DB_TYPE=postgres\nDB_HOST=%s\nDB_PORT=%s\nDB_NAME=%s\nDB_USERNAME=%s\nDB_PASSWORD=\n' '$(LOCAL_DB_HOST)' '$(LOCAL_DB_PORT)' '$(DB_NAME)' "$$(id -un)"; } > "$(BACKEND_ENV)"
	@echo "$(BACKEND_ENV) 생성: DB_TYPE=postgres DB_HOST=$(LOCAL_DB_HOST) DB_PORT=$(LOCAL_DB_PORT) DB_NAME=$(DB_NAME) DB_USERNAME=$$(id -un) (비밀번호는 ~/.pgpass)"
else
	@umask 077 && { grep -vE '^(DB_TYPE|DB_HOST|DB_PORT|DB_NAME)=' "$(BACKEND_ENV_SRC)"; \
		printf 'DB_TYPE=mysql\nDB_HOST=%s\nDB_PORT=%s\nDB_NAME=%s\n' '$(LOCAL_DB_HOST)' '$(LOCAL_DB_PORT)' '$(DB_NAME)'; } > "$(BACKEND_ENV)"
	@echo "$(BACKEND_ENV) 생성: DB_TYPE=mysql DB_HOST=$(LOCAL_DB_HOST) DB_PORT=$(LOCAL_DB_PORT) DB_NAME=$(DB_NAME)"
endif

# 실제 DB에 붙는 날짜 통합 테스트(#79, 두 DB는 #80). 실행마다 이 이슈의 DB(DB_NAME)를 지우고 다시 만든 뒤 마이그레이션 전체를 적용한다.
# DB_TYPE=postgres면 로컬 PostgreSQL에서 돈다. make check(CHECK_TARGETS)에는 넣지 않고
# CI의 별도 job(db-test, MySQL 8.4·PostgreSQL 16 service 컨테이너 matrix)이 돈다(#79·#80 결정).
# 계정은 DB_TEST_USERNAME·DB_TEST_PASSWORD 환경변수, 없으면 테스트 코드가 MySQL은 ~/.my.cnf [client],
# PostgreSQL은 OS 사용자 이름 + ~/.pgpass를 쓴다(make에는 비밀번호가 없다).
# 테스트 코드가 호스트(127.0.0.1·localhost)와 DB 이름(melo_dev_<번호>)을 다시 검사한다. Node는 TZ=UTC(npm run test:db).
.PHONY: backend-db-test
# ISSUE=0(main·이슈 번호 없는 브랜치)의 melo_dev_0은 메인 체크아웃 개발 DB라 CI(컨테이너 DB)에서만 허용한다.
backend-db-test: install ## 백엔드 날짜 통합 테스트(실제 DB, DB_TYPE=mysql|postgres, DB_NAME을 지우고 다시 만듦. make check 밖)
	@[ "$(ISSUE)" != 0 ] || [ "$$CI" = true ] || { echo "ISSUE=0($(DB_NAME))은 메인 체크아웃 개발 DB라 지우지 않습니다. 이슈 브랜치에서 실행하거나 ISSUE=N을 지정하세요" >&2; exit 1; }
	@case "$(LOCAL_DB_HOST)" in 127.0.0.1|localhost) ;; *) echo "LOCAL_DB_HOST($(LOCAL_DB_HOST))가 로컬이 아니라 중단합니다" >&2; exit 1;; esac
	DB_TEST_TYPE=$(DB_TYPE) DB_TEST_HOST=$(LOCAL_DB_HOST) DB_TEST_PORT=$(LOCAL_DB_PORT) DB_TEST_NAME=$(DB_NAME) npm run test:db -w $(BACKEND)

# 로컬 DB에만 마이그레이션을 실행한다(운영 DB 마이그레이션은 메인 체크아웃에서 사용자가 한다).
# .env와 LOCAL_DB_HOST가 모두 로컬인지, .env의 DB_TYPE(없으면 mysql)이 make의 DB_TYPE과 같은지 먼저 확인하고,
# 셸 환경변수로도 넘긴다(typeorm.datasource.ts는 override 없이 dotenv를 읽어 셸 값이 우선).
# 마이그레이션 폴더는 DB_TYPE이 고른다(mysql: src/migrations, postgres: src/migrations-postgres).
db-migrate: install ## 로컬 DB(DB_NAME)에 마이그레이션 실행(DB_TYPE=mysql|postgres). .env의 DB_HOST가 로컬이 아니면 거부
	@case "$(LOCAL_DB_HOST)" in 127.0.0.1|localhost) ;; *) echo "LOCAL_DB_HOST($(LOCAL_DB_HOST))가 로컬이 아니라 중단합니다" >&2; exit 1;; esac
	@h=$$(sed -nE 's/^DB_HOST=//p' "$(BACKEND_ENV)" 2>/dev/null | tail -1); n=$$(sed -nE 's/^DB_NAME=//p' "$(BACKEND_ENV)" 2>/dev/null | tail -1); \
	t=$$(sed -nE 's/^DB_TYPE=//p' "$(BACKEND_ENV)" 2>/dev/null | tail -1); \
	case "$$h" in 127.0.0.1|localhost) ;; *) echo "$(BACKEND_ENV)의 DB_HOST가 로컬(127.0.0.1·localhost)이 아니라 중단합니다(make backend-env 참고)" >&2; exit 1;; esac; \
	[ "$$n" = "$(DB_NAME)" ] || { echo "$(BACKEND_ENV)의 DB_NAME이 $(DB_NAME)이 아니라 중단합니다" >&2; exit 1; }; \
	[ "$${t:-mysql}" = "$(DB_TYPE)" ] || { echo "$(BACKEND_ENV)의 DB_TYPE($${t:-mysql})이 $(DB_TYPE)이 아니라 중단합니다(make db-migrate DB_TYPE=$${t:-mysql})" >&2; exit 1; }
	DB_TYPE=$(DB_TYPE) DB_HOST=$(LOCAL_DB_HOST) DB_PORT=$(LOCAL_DB_PORT) DB_NAME=$(DB_NAME) npm run db:migration:run -w $(BACKEND)

# ---- MySQL ↔ PostgreSQL 데이터 이전(#81). 절차는 apps/backend/docs/postgres-cutover.md ----
# 두 로컬 DB 사이에서만 돈다(스크립트가 호스트를 다시 검사한다. 운영 데이터는 덤프로 로컬에 옮겨 와서 돌린다).
# 계정은 db-create와 같다(MySQL ~/.my.cnf, PostgreSQL OS 사용자 + ~/.pgpass). DB_TYPE과는 상관없이 두 서버를 함께 쓴다.
# DB 이름 기본값은 이 이슈의 DB(DB_NAME). 리허설·운영 전환에서 다른 이름을 쓰면 TRANSFER_MYSQL_DB·TRANSFER_PG_DB로 넘긴다.
TRANSFER_FROM     ?= mysql
TRANSFER_MYSQL_DB ?= $(DB_NAME)
TRANSFER_PG_DB    ?= $(DB_NAME)
TRANSFER_ARGS      = --mysql-db $(TRANSFER_MYSQL_DB) --pg-db $(TRANSFER_PG_DB) --host $(LOCAL_DB_HOST) --mysql-port $(LOCAL_MYSQL_PORT) --pg-port $(LOCAL_PG_PORT)

.PHONY: db-transfer-pg-schema db-transfer db-transfer-verify
# 이전 대상 PostgreSQL을 준비한다: TRANSFER_PG_DB가 없으면 만들고 마이그레이션(src/migrations-postgres)만 적용한다.
# 접속 값(DB_TYPE·DB_HOST…·DB_SSL*)은 모두 셸로 넘긴다. CLI의 dotenv는 override 없이 읽어 이미 있는 셸 값을 덮지 않으므로
# .env가 다른 DB를 가리키는 메인 체크아웃에서도 운영 전환용 로컬 DB(예: melo_dev_cutover)를 만들 수 있다.
# datasource의 dotenv/config는 DOTENV_CONFIG_PATH=/dev/null로 .env를 아예 읽지 않게 한다.
db-transfer-pg-schema: install ## 로컬 PostgreSQL에 TRANSFER_PG_DB를 만들고 마이그레이션만 적용(이전 대상 준비, .env 안 씀)
	@case "$(LOCAL_DB_HOST)" in 127.0.0.1|localhost) ;; *) echo "LOCAL_DB_HOST($(LOCAL_DB_HOST))가 로컬이 아니라 중단합니다" >&2; exit 1;; esac
	@case "$(TRANSFER_PG_DB)" in *[!A-Za-z0-9_]*|'') echo "TRANSFER_PG_DB는 영문·숫자·_만 씁니다" >&2; exit 1;; esac
	@if [ "$$($(PSQL) -X -q -At -v ON_ERROR_STOP=1 -h $(LOCAL_DB_HOST) -p $(LOCAL_PG_PORT) -d postgres -c "SELECT 1 FROM pg_database WHERE datname = '$(TRANSFER_PG_DB)'")" = 1 ]; then \
		echo "$(TRANSFER_PG_DB)이 이미 있습니다(PostgreSQL). 마이그레이션만 확인합니다"; \
	else echo "CREATE DATABASE $(TRANSFER_PG_DB) (PostgreSQL)"; $(PSQL) -X -q -v ON_ERROR_STOP=1 -h $(LOCAL_DB_HOST) -p $(LOCAL_PG_PORT) -d postgres -c "CREATE DATABASE \"$(TRANSFER_PG_DB)\" ENCODING 'UTF8' TEMPLATE template0"; fi
	cd $(BACKEND) && DOTENV_CONFIG_PATH=/dev/null DB_TYPE=postgres DB_HOST=$(LOCAL_DB_HOST) DB_PORT=$(LOCAL_PG_PORT) DB_NAME=$(TRANSFER_PG_DB) \
		DB_USERNAME=$$(id -un) DB_PASSWORD= DB_SSL= DB_SSL_CA_PATH= npm run db:migration:run

db-transfer: install ## 로컬 MySQL ↔ PostgreSQL 행 이전(TRANSFER_FROM=mysql|postgres, 대상은 스키마만 적용한 빈 DB)
	npm run db:transfer -w $(BACKEND) -- --from $(TRANSFER_FROM) $(TRANSFER_ARGS)

db-transfer-verify: install ## 로컬 MySQL과 PostgreSQL 데이터 비교(행 수·합계·전체 행 해시·날짜 표본, TRANSFER_REPORT=절대 경로)
	npm run db:transfer:verify -w $(BACKEND) -- $(TRANSFER_ARGS) $(if $(TRANSFER_REPORT),--report $(TRANSFER_REPORT))
