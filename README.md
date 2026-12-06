# MELO

식단·영양 관리 앱 MELO의 모노레포. 백엔드(NestJS), 웹(React + Vite), 모바일 앱(Expo React Native)을 한 저장소에서 다룬다.

> 합치는 중이다. 운영 배포는 전환일까지 기존 저장소(백엔드 `3hyeonS/menu-ranker`, 프론트 `ihyeeun/melo`)에서 나간다. 진행 상황은 열린 `plan:` 이슈를 본다.

## 구조

```
apps/backend/        백엔드(NestJS 10, MySQL·TypeORM, Gemini). menu-ranker 기록 보존 이동
apps/web/            웹(React 19 + Vite, Vercel). 앱 WebView가 띄운다 ← 이동 예정
apps/mobile/         모바일 앱(Expo SDK 54, EAS)                     ← 이동 예정
packages/api-types/  백엔드 Swagger에서 생성한 API 타입               ← 예정
.claude/             Claude Code 하네스(훅·스킬·권한)
.github/workflows/   CI(make check)
docs/                에이전트 작업 흐름, 직접 이해할 핵심 범위
CLAUDE.md            에이전트 공통 규칙(앱별 규칙은 apps/*/CLAUDE.md)
Makefile             명령 모음(make help). 하네스 공통 타깃은 Makefile.harness
```

## 준비

| 도구 | 버전 | 확인 |
|---|---|---|
| Node | `.nvmrc`(20.20.1) | `node --version` |
| python3 | 3.9 이상(훅 테스트) | `python3 --version` |
| git | 2.28 이상 | `git --version` |
| GNU make | 3.81 이상 | `make --version` |
| gh | 로그인 | `gh auth status` |
| Claude Code, Orca | — | `claude --version`, `orca --version` |

## 명령

```sh
make help        # 명령 목록
make dev-env     # 이 worktree의 이슈 번호·포트·DB 이름
make check       # PR 전 전체 검사(CI와 같음)
make backend-test   # 백엔드 단위 테스트(apps/backend, 처음이면 npm ci부터)
make backend-build  # 백엔드 빌드(apps/backend/dist)
make hooks-test  # Claude Code 훅 테스트
```

## 백엔드 로컬 실행

```sh
make dev-env                                   # 이 worktree의 API_PORT 확인(예: 이슈 1 → 13001)
cd apps/backend && PORT=13001 npm run start:dev
```

- `apps/backend/.env`가 있어야 한다(커밋하지 않는다). 백엔드는 `dotenv.config({ override: true })`라서 `.env`에 `PORT`가 있으면 그 값이 위 `PORT=`보다 우선한다.
- `apps/backend/.env.example`은 아직 없다. 변수 목록은 `apps/backend/README.md`와 설정 코드(`apps/backend/src/config/`)를 본다. TODO: `.env.example` 추가 여부는 사용자와 정한다.

## 병렬 작업 포트·DB

브랜치 이름의 이슈 번호(`feat/#12-x` → 12)로 로컬 자원을 나눈다. `main`은 기본값.

| 자원 | main | 이슈 N |
|---|---|---|
| 백엔드 API | 3000 | 13000+N |
| 웹(Vite) | 5173 | 15000+N |
| Metro(Expo) | 8081 | 18000+N |
| 로컬 MySQL DB | `melo_dev_0` | `melo_dev_N` |

## 작업 방식

이슈 → `<타입>/#<이슈번호>-<설명>` 브랜치 → PR(`Closes #N`) → merge commit 머지. `main` 직접 커밋·push는 훅이 막는다. 세션은 메인 / 계획별 오케스트레이터 / 이슈별 작업자 3단으로 나눈다(`docs/agent-workflow.md`, `CLAUDE.md`).

## 환경변수

앱별 `.env.example`이 기준이다(이동 후 `apps/*/.env.example`). `.env` 파일은 커밋하지 않는다. 비밀값은 GitHub Secrets·EAS·Vercel 환경변수에 둔다.
