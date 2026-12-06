# MELO 개발 명령 모음. `make help`로 목록을 본다.
# CI(.github/workflows/ci.yml)도 `make check`를 호출하므로 로컬과 CI 검사가 같다.
#
# 합치기 진행 상황에 따라 아래 변수를 채운다(계획 이슈 `plan: 모노레포 합치기`):
#   - 백엔드·프론트 이동 이슈: CHECK_TARGETS에 각 앱의 test·build 타깃 추가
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
CHECK_TARGETS       :=
ISSUE_CLEAN_TARGETS :=
.DEFAULT_GOAL := help
include Makefile.harness
