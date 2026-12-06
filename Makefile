# MELO 개발 명령 모음. `make help`로 목록을 본다.
# CI(.github/workflows/ci.yml)도 `make check`를 호출하므로 로컬과 CI 검사가 같다.
#
# 합치기 진행 상황에 따라 아래 변수를 채운다(계획 이슈 `plan: 모노레포 합치기`):
#   - 백엔드·프론트 이동 이슈: CHECK_TARGETS에 각 앱의 test·build 타깃 추가(백엔드: backend-test·backend-build)
#     앱 자체 lock을 쓰는 동안 앱을 추가하면 ci.yml의 cache-dependency-path와 install 단계도 함께 고친다
#   - workspaces 이슈: 루트 npm 명령, lint 타깃, 로컬 DB 타깃(ISSUE_CLEAN_TARGETS)
#   - API 타입 이슈: GENERATED_PATHS := packages/api-types, generate 타깃, CHECK_TARGETS 맨 앞에 generate-check

# 이름:기본포트:이슈별 기준포트 → API_PORT, WEB_PORT, METRO_PORT. 예) 브랜치 feat/#12-x → 13012, 15012, 18012
#   API   = 백엔드(NestJS, apps/backend). 기본 3000은 백엔드 PORT 기본값
#   WEB   = 웹(Vite, apps/web). 앱 WebView가 이 주소를 띄운다
#   METRO = 앱 번들러 개발 서버(Expo/Metro, apps/mobile)
HARNESS_PORTS       := API:3000:13000 WEB:5173:15000 METRO:8081:18000
# 로컬 MySQL DB 이름 → melo_dev_<이슈번호> (DB_NAME)
DEV_DB_PREFIX       := melo
GENERATED_PATHS     :=
CHECK_TARGETS       := backend-test backend-build
ISSUE_CLEAN_TARGETS :=
.DEFAULT_GOAL := help
include Makefile.harness

# ---- 백엔드(apps/backend) ----
# 루트 npm workspaces가 생기기 전까지(workspaces 이슈) apps/backend 자체 package-lock.json으로 설치한다.
# 검사 내용은 menu-ranker CI(apps/backend/.github/workflows/deploy.yml)와 같다: npm ci → npm test -- --runInBand → npm run build.
BACKEND_DIR := apps/backend

# npm ci가 끝나면 node_modules/.package-lock.json이 생긴다. lock 파일이 그보다 새로울 때만 다시 설치한다.
# 파일 시각만 비교하므로 lock에 없는 패키지를 직접 설치했거나 node_modules가 꼬였으면 `make -B backend-install`로 강제 재설치한다.
$(BACKEND_DIR)/node_modules/.package-lock.json: $(BACKEND_DIR)/package-lock.json
	cd $(BACKEND_DIR) && npm ci

.PHONY: backend-install backend-test backend-build
backend-install: $(BACKEND_DIR)/node_modules/.package-lock.json ## 백엔드 의존성 설치(lock이 바뀌었을 때만 npm ci)

backend-test: backend-install ## 백엔드 단위 테스트(jest --runInBand)
	cd $(BACKEND_DIR) && npm test -- --runInBand

backend-build: backend-install ## 백엔드 빌드(nest build → apps/backend/dist)
	cd $(BACKEND_DIR) && npm run build
