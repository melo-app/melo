# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

<!-- 규칙 파일은 CLAUDE.md만 쓴다(Codex 미사용). 이 파일은 200줄 이하로 유지하고, 앱 하나에만 해당하는 규칙은 apps/*/CLAUDE.md로 내린다. -->

## 프로젝트 상태

MELO: 식단·영양 관리 앱. 백엔드(NestJS), 웹(React + Vite, 앱 WebView 안의 실제 화면), 모바일 앱(Expo React Native 껍데기: 로그인·건강 데이터·카메라·WebView)을 한 저장소로 합치는 중이다(2026-12-06 시작). 두 사람이 기획·개발을 모두 맡고 구현은 대부분 에이전트가 한다.

- **운영 배포는 이 저장소에서 나간다**(전환 #7, 방식은 아래 "구현 원칙 > 배포"): 백엔드는 2026-12-06, 웹은 2026-12-14(UTC)부터. 앱은 이 저장소의 `apps/mobile`에서 EAS로 빌드하고, 이 저장소에서의 첫 빌드는 아직 확인 전이다. 기존 저장소(`3hyeonS/menu-ranker`, `ihyeeun/melo`)에는 push하지 않고, 그 체크아웃에서 `eas build`·`eas update`도 실행하지 않는다(같은 EAS 프로젝트·version이라 옛 JS가 운영 앱에 내려간다). 기준점(menu-ranker `3f6f96f`, ihyeeun/melo `05e2ee0`) 이후 옮겨 올 커밋은 없다(2026-12-15 확인).
- 순서: **동작을 바꾸지 않고 합치기 → 그 뒤 리팩토링을 이슈 단위로.** 이동 PR과 리팩토링 PR을 섞지 않는다.
- 진행 중인 계획은 열린 `plan:` 이슈에서 본다.

근거 문서:
- MELO 2인 체제 전환 준비안 — https://claude.ai/artifact/WwpKBPWZ65dbpF4ur9Kz7K (Claude Docs. 모노레포 구조, 계정·권한, 안전장치, 진행 순서의 기준)
- 기획서(Notion)·디자인(Figma): 각 이슈 본문의 링크. MCP 연결은 사용자가 직접 한다.

문서와 코드가 다르면 어느 쪽으로도 임의로 맞추지 말고 사용자에게 확인한다. 문서에 없는 새 미결 사항은 설정값/TODO로 남기고 사용자에게 확인한다.

## 문서 작성 규칙 (공식 문서: README·docs/)

- 문서는 그 서비스 자체로 읽히게 쓴다. 다른 프로젝트와의 비교·개인 회고는 쓰지 않는다.
- 사용자가 문서에서 직접 지운 내용은 다시 넣지 않는다. 꼭 필요해 보이면 채팅에서 한 줄로 묻는다.

## 작업 절차

모든 작업은 **이슈 생성 → 새 브랜치 → PR → 이슈 Closing** 순서로 진행한다. `main`에 직접 커밋·푸시하지 않는다. GitHub ruleset `main 보호`가 막는다: 직접 push·강제 push·삭제 금지, PR 필수(승인 0명, merge commit만), CI 세 job 통과 필수, 우회 없음(#101). 로컬 훅도 main 커밋·push를 막는다.

1. `gh issue create`로 작업 단위 이슈를 만든다(만들기 전 `gh issue list --search`로 중복 확인).
2. `main`에서 `<타입>/#<이슈번호>-<짧은-설명>` 브랜치(예: `feat/#12-profile-api`).
3. PR 본문에 `Closes #<이슈번호>`.
4. 실행 방법·환경변수·명령·디렉터리 구조가 바뀌거나 기능이 완성되면 같은 PR에서 `README.md`도 갱신한다.
5. `CLAUDE.md`를 수정하는 PR에서는 파일 전체를 점검해 PR 본문에 적는다: 200줄 초과 여부, 코드와 어긋난 내용, README·코드와 중복, 하위 `CLAUDE.md`로 옮길 규칙.
6. PR 직전 `make check`가 통과한 변경분을 `/code-review`로 검토하고, 지적마다 반영 여부와 이유를 PR 본문에 적는다. 리뷰 후 고쳤으면 검사를 다시 돌린다.
7. 머지는 기본 merge commit(`gh pr merge --merge`). **기존 저장소 기록을 옮겨 오는 PR은 반드시 merge commit**으로 머지한다(squash·rebase는 옮긴 기록을 뭉개거나 다시 쓴다).
8. 머지되면 오케스트레이터가 정리한다(절차는 `.claude/skills/merge-cleanup/SKILL.md`: 머지·미커밋 확인 → 원격 브랜치 삭제 → worktree·이슈별 자원 삭제 → `git fetch --prune`).

세션은 3단으로 나눈다(근거·명령은 `docs/agent-workflow.md`). Orca를 쓴다.
- **메인 세션**(메인 체크아웃): 계획·질문·문서. 작업 이슈와 계획 이슈(`plan:`)를 만들고 오케스트레이터를 띄운다(`/launch-orchestrator`). 작업 알림을 받지 않고, 결과는 계획 이슈에서 읽는다. 운영 배포 확인·운영 DB 작업·전환 단계도 메인 체크아웃에서 한다.
- **오케스트레이터**(계획마다 1개, 메인 체크아웃, 파일 수정 안 함): 이슈별 작업자를 띄우고(지시문은 `worker-spec` 스킬) 머지 순서·rebase·CI·완료 검증·머지·정리를 맡는다. 설계 질문에 대신 답하지 않는다. 배포 등 사용자 단계는 자기 채팅에서 요청하고, 끝나면 계획 이슈에 결과 댓글을 남기고 그 이슈를 닫는다.
- **작업자**(이슈마다 worktree 1개): 구현·PR. 설계 결정은 작업자 채팅에서 사용자에게 직접 묻고, 오케스트레이터에는 완료와 막힘만 보고한다.

세션끼리 대화를 모르므로 결정·진행 상황은 이슈·PR 댓글("## 결정")에 남기고, 새 세션은 이슈·PR부터 읽는다. 프로젝트 전체 규칙이 된 결정은 이 파일에 반영한다.
- **GitHub 기록(이슈·댓글·PR·커밋 메시지)에 사용자 채팅 응답을 인용하지 않는다**(공개 저장소, 수정 이력이 남는다. #87). 결정 댓글은 무엇을·왜 정했는지와 버린 대안만 쓰고, 출처는 "사용자가 정함"까지만 적는다.

## 진행 원칙

- **배포된 앱이 먼저.** 스토어에 깔린 옛 버전 앱이 지금 API를 부른다. 계약을 지키는 변경인지 먼저 확인하고, 화면 변경은 시뮬레이터·웹에서 직접 눌러 확인한다.
- **핵심 범위**: 섭취 영양 계산, 기본 칼로리·탄단지(BMR) 계산, 식단 점수, 메뉴 추천 순위. 이 영역은 PR을 작게 나누고 손계산 테스트를 쓰며 파일별 동작을 자세히 설명한다. 범위·PR 기준은 `docs/core-scope.md`. 나머지는 동작 확인 위주.
- **확인 병목 줄이기**: 동시 작업 세션은 2개 정도, 이슈는 작게. 기계로 검사할 수 있는 규칙은 문장보다 테스트·CI·훅으로 옮긴다.
- **실패 경로를 처음부터**: 외부 의존(Gemini·S3·카카오 등)이 실패할 때의 대체 동작을 정하고, Fake 구현으로 오류·타임아웃을 주입해 검증한다. 증거는 로컬·배포·측정을 구분해 남긴다.
- **AI는 보조, 판단은 사람**: AI가 만든 결과(영양 추정·메뉴 분류 태그 등)의 확정과 평가 해석은 사용자가 한다.

## MELO 고유 규칙 (예외 없음)

- **API 계약을 함부로 바꾸지 않는다.** 경로, 요청 DTO 필드, 응답 키·형태·타입, 상태 코드, 에러 형식, 오타가 있는 기존 경로·키(`/userAuth/defaltRatio`, `'recorded-dates'` 등)까지 그대로 둔다. 계약 스냅샷 테스트(`apps/backend/src/contract/`)를 유지하고, 깨지면 계약 변경부터 의심한다. 생성 타입(`packages/api-types`) + 앱·웹 타입 검사가 두 번째 안전장치다.
- 백엔드 코드 규칙(타임존 코드, 레거시 추천 파이프라인 보존, 브랜드 수집 규칙 문서, 엔티티 변경 시 마이그레이션 알림)은 `apps/backend/CLAUDE.md`에 있다.
- 마이그레이션, 대량 import, 벡터 인덱싱, 벤치마크, 외부 API를 부르는 스크립트는 사용자 허락 없이 실행하지 않는다.
- 운영 DB 조회는 읽기 전용 트랜잭션(PostgreSQL `BEGIN READ ONLY`, MySQL `START TRANSACTION READ ONLY`)에서 SELECT만 한다. 예외: 마이그레이션 상태 확인·적용은 `make prod-migrate-*`로만(메인 체크아웃, 사용자 승인 후. `apps/backend/docs/deployment.md` "DB 마이그레이션").
- 운영 EC2는 메모리가 911MB다. 앱이 떠 있는 상태로 서버에서 `npm ci`·빌드를 돌리면 서버가 멈춘다.

## 구현 원칙

명령은 `Makefile`에 모은다(`make help`, 처음 설치는 `make setup`). 하네스 타깃은 `Makefile.harness`(include). PR 전에는 `make check`, CI(`.github/workflows/ci.yml`)도 같은 타깃을 호출한다. 실제 DB에 붙는 백엔드 날짜 통합 테스트는 `make check` 밖의 `make backend-db-test [DB_TYPE=postgres]`이고 CI는 별도 job으로 두 DB 모두 돈다(백엔드 날짜·DB 설정·쿼리를 바꾸면 로컬에서도 두 DB로 돌린다, `apps/backend/CLAUDE.md`). 디렉터리·명령 설명은 `README.md`. Node는 루트 `.nvmrc`(20.20.1) 하나로 맞춘다.

- **API는 백엔드 코드가 원본.** 컨트롤러·DTO와 Swagger 데코레이터 수정 → `make generate`(Nest preview 모드로 DB 연결 없이 `packages/api-types/openapi.json` 추출 → `src/schema.gen.ts` 생성) → 생성물 커밋 → 웹·앱 수정 순서. 생성 파일은 직접 고치지 않고(훅이 막는다, `GENERATED_FILE_PATTERNS`), `make generate-check`(`make check` 맨 앞)가 생성물이 최신인지 검사한다. 패키지 규칙은 `packages/api-types/CLAUDE.md`.
- **기존 응답 형식을 유지한다.** 성공 `{message, statusCode, data}`(`ResponseTransformInterceptor` + `@ResponseMsg`), 에러 `{message, statusCode, error}`(`CustomHttpExceptionFilter`). 새 API도 같은 형식을 쓴다. 다른 오류 체계로 바꾸려면 강제 업데이트가 갖춰진 뒤 사용자와 정한다.
- **설정은 환경변수로.** 앱별 `.env.example`이 변수 목록의 기준이고 설정 코드와 함께 갱신한다. `EXPO_PUBLIC_*`·`VITE_*`는 번들에 그대로 들어가는 공개값이므로 비밀값을 넣지 않는다. 비밀값은 GitHub Secrets·EAS·Vercel 환경변수에 두고, 이미 발급받은 키·토큰을 그대로 옮겨 쓴다.
- **외부 의존 실패가 서비스를 막지 않는다.** 외부 호출은 추상 클래스(DI 토큰) 뒤에 두고 Fake 구현으로 테스트한다(예: `GeminiClient`/`FakeGeminiClient`, `FileStorage`/`FakeFileStorage`).
- **테스트.** 새 외부 패키지·도구 도입은 사용자와 먼저 정한다. 보고할 때는 실행한 검사와, 서비스·자격 증명이 없어 건너뛴 검사를 구분해 적는다.
- **훅.** `.claude/settings.json`의 PreToolUse 훅(`.claude/hooks/guard.py`)이 생성 파일 편집, main 커밋과 main으로의 push, 인증서·서명 키를 여는 셸 명령, GitHub 기록(`gh issue`·`gh pr` 쓰기, `gh api`, `git commit`)의 사용자 응답 인용(보조 검사)을 exit 2로 막는다. 훅이 실패하거나 시간을 넘겨도 막는다(`onFailure: "block"`). 규칙을 바꾸면 `.claude/hooks/test_guard.py`도 고친다(`make hooks-test`, `make check`·CI에 포함).
- **연쇄 수정은 문서로.** 하나를 바꾸면 여러 곳을 함께 고쳐야 하는 경우 그 목록을 해당 폴더 `CLAUDE.md`에 "X를 바꾸면 Y도" 형식으로 적는다(앱별은 `apps/*/CLAUDE.md`, 루트 파일은 아래 "X를 바꾸면 Y도").
- **병렬 작업.** 이슈 번호로 로컬 포트·DB 이름을 자동 분리한다(브랜치 `#N` → API `13000+N`, 웹 `15000+N`, Metro `18000+N`, DB `melo_dev_N`. `make dev-env`로 확인). 공유 컨테이너는 메인 체크아웃에서만 띄운다. 프로세스는 이름(`pkill`)이 아니라 직접 띄운 PID로만 끈다. 병렬 PR이 충돌하면 나중에 머지되는 쪽이 rebase하고 검사를 다시 돌린다.
- **배포.** 백엔드: `apps/backend/**` 등 백엔드 관련 경로가 바뀐 `main` push만 EC2로(루트 `deploy.yml`). 저장소 변수 `DEPLOY_ENABLED=true`일 때만 돌고, 끄고 켜는 일은 사용자가 한다(현재 상태는 `README.md` "배포"). 서버에서는 설치·빌드하지 않고 CI가 만든 tar(dist + 백엔드 운영 의존성)를 받는다. DB 마이그레이션은 배포에 넣지 않는다. 절차·서버 구조는 `apps/backend/docs/deployment.md`. 웹: `main`에 웹 관련 경로가 바뀐 머지만 Vercel 운영 배포, 미리보기 배포 없음(`apps/web/CLAUDE.md` "빌드·배포·환경변수"). 앱: `version`을 올린 머지만 EAS 스토어 빌드(iOS는 TestFlight까지, `.github/workflows/mobile-release.yml`). 그런 PR은 머지가 곧 스토어 빌드라 사용자가 직접 머지한다. 심사 제출·Play Console 업로드·OTA는 사람이 한다(`apps/mobile/CLAUDE.md` "출시 빌드").

## X를 바꾸면 Y도 (루트 파일)

- 앱을 추가·이동하면 → 루트 `package.json`의 `workspaces`(`apps/*`·`packages/*` 밖이면), 루트에서 `npm install`로 `package-lock.json` 갱신, `Makefile`의 앱 타깃·`CHECK_TARGETS`, `README.md` 구조 표, 새 폴더의 `CLAUDE.md`, 루트 `.vscode/settings.json`의 `eslint.workingDirectories`(ESLint를 쓰는 앱이면).
- `packages/*`를 추가·이동하거나 웹 설치·빌드에 쓰이는 루트 파일(`.npmrc` 등)을 추가하면 → 웹 배포 판정 경로 `apps/web/scripts/vercel-ignore-build.sh`의 `WATCH_PATHS`와 그 테스트(웹이 쓰는 경로면). 빠뜨리면 그 경로만 바뀐 머지가 웹에 배포되지 않는다.
- 의존성을 추가·변경하면 → 루트에서 `npm install --install-strategy=nested <패키지> -w <workspace>`로 하고 루트 `package-lock.json`을 함께 커밋한다. 앱 폴더에 `package-lock.json`을 만들지 않는다. `nested`를 빼면 npm이 새 패키지를 루트로 올리면서 다른 앱의 더 오래된 같은 패키지를 지워 버전이 바뀐다(#5에서 확인). lock diff에서 기존 항목이 바뀌지 않았는지 확인한다.
- `.github/workflows/mobile-release.yml`을 바꾸면 → `apps/mobile/CLAUDE.md` "출시 빌드"와 `README.md` "배포" 표도. `on.push`에 paths 필터를 넣지 않는다(변경 파일이 300개를 넘는 push는 워크플로가 시작되지 않아 version을 올린 머지가 빠진다).
- `.github/workflows/deploy.yml`의 `on.push.paths`를 바꾸면 → 같은 파일 `Refuse stale commit` 단계의 `git log` 경로와 `apps/backend/docs/deployment.md` "언제 배포되나"도.
- `.github/workflows/ci.yml`에서 main 대상 PR에 보고되는 체크 이름이나 실행 여부가 바뀌면 → ruleset `main 보호`의 필수 검사 목록(`gh api repos/melo-app/melo/rulesets`)도 같이 고친다. 해당하는 변경: job `name:`, matrix `label`·항목(체크 이름이 `backend db test (<label>)`), job 추가·삭제, `on:`의 `pull_request` 트리거·`branches`·경로 필터, merge queue 도입(`merge_group` 트리거 필요). 필수 검사 이름이 보고되지 않는 PR은 "대기"로 남아 머지되지 않고 우회도 없다(#101).
- 공통 규칙을 앱 하나에만 해당하게 바꾸면 → 그 앱 `CLAUDE.md`로 내리고 여기엔 한 줄 포인터만 둔다.

## 설명 규칙

사용자는 TypeScript NestJS(이 저장소의 백엔드)에 익숙하고, React Native·Expo·EAS, React·Vite, Vercel, npm workspaces는 처음이거나 익숙하지 않다. 작업 보고와 PR 본문에는 항상:

- 추가·변경한 파일별 역할과 핵심 흐름, 왜 그렇게 구성했는지
- 새로 등장한 관용구·라이브러리·인프라 개념의 짧은 설명. NestJS 대응 개념(Module/DI, Controller, Guard, Interceptor, ExceptionFilter, ConfigModule 등)이 있으면 함께
- 이미 설명한 개념은 반복하지 않는다

사용자에게 보이는 모든 텍스트·커밋 메시지·PR 본문은 한국어로 쓴다(코드·식별자는 원문).

## 아키텍처 요약

- `apps/backend`: NestJS 10. 주 DB는 TypeORM으로 `DB_TYPE=mysql|postgres` 둘 다 돈다(#80). 운영은 2026-12-12부터 PostgreSQL(RDS `melo-vector` 인스턴스의 `melo` DB, 전환 기록 #13)이고, 옛 RDS MySQL은 관찰 1주 뒤 지운다. 같은 인스턴스의 `melo_vector` DB(pgvector)는 메뉴 임베딩 검색용 선택 사이드카(`VECTOR_DB_*`, 주 DB와 별개 연결). Gemini REST(axios 직접), S3 업로드. 운영은 EC2 한 대(pm2 앱 `main`, Node 20.20.1, `/health`).
- `apps/web`: React 19 + Vite. Stackflow(화면 스택), TanStack Query, zustand, Seed Design. Vercel 배포. 앱 WebView가 이 웹을 띄운다.
- `apps/mobile`: Expo SDK 54(RN 0.81, expo-router). 카카오·Apple 로그인, HealthKit·Health Connect, 카메라, 웹을 띄우는 WebView. EAS 빌드·업데이트, Sentry.
- `packages/api-types`(`@melo/api-types`): 백엔드 Swagger에서 추출한 `openapi.json`, 생성 타입(`src/schema.gen.ts`), 보조 타입(`src/index.ts`). 웹·앱이 `import type`으로 쓴다(전환은 #8).
- npm workspaces로 묶는다(#3). 앱별 규칙·구조·연쇄 수정은 `apps/*/CLAUDE.md`·`packages/*/CLAUDE.md`.

## 시크릿 파일

**이 저장소는 사용자 전역 규칙(`~/.codex/AGENTS.md`)의 env 파일 읽기 금지를 적용하지 않는다.** `.env` 계열 파일은 읽어도 된다(DB 접속 확인, 설정 점검 등). 단:

- 비밀번호·API 키·토큰 값을 대화·로그·커밋·PR에 그대로 출력하지 않는다. 필요하면 앞 몇 글자만 마스킹한다. 변수 목록을 볼 때는 이름만 뽑는다(`cut -d= -f1`). 형식이 `이름=값`이 아닌 메모 파일은 줄 전체가 값일 수 있으니 이름 추출 결과도 출력 전에 확인한다.
- env 파일은 커밋하지 않는다(`.gitignore`). `.env.example`은 비밀값 없이 커밋한다. 백엔드는 `dotenv.config({ override: true })`라 `.env`가 프로세스 환경변수보다 우선한다.
- 인증서·서명 키(`*.pem`, `*.p8`, `*.p12`, `*.mobileprovision`, `*.jks`, `*.keystore`)와 `~/.ssh`·`~/.aws` 아래 파일은 읽지 않는다. 세 곳(`.gitignore`, `.claude/settings.json` deny, 훅 `SECRET_FILE_PATTERNS`)이 같아야 하고 `make hooks-test`가 검사한다. 새 종류를 추가하면 세 곳을 함께 고친다.
- 변수 값을 출력하는 명령(`make -p`, `env` 전체 출력 등)을 쓰지 않는다.
- 외부 API로 사용자 데이터를 보내는 새 기능은 사용자 확인 없이 만들지 않는다.

## 외부 시스템

- MCP 서버를 직접 설치·등록하지 않는다(Notion·Figma MCP는 사용자가 연결한다).
- 운영 서버·운영 DB·스토어·Vercel·EAS·기존 저장소(`menu-ranker`, `ihyeeun/melo`) 설정에 쓰는 작업은 실행 직전 사용자 승인을 받는다.
