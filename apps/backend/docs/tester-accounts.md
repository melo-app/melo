# 사용자 권한과 테스트 계정

사용자 권한(`user.authorityRole`)은 `USER`, `TESTER`, `ADMIN` 세 가지입니다.
- 값은 `authority.role`을 참조합니다. `authority` 시드 3행은 마이그레이션에 없어서, 새 DB에는 손으로 넣습니다.
- 별도 `is_tester` 필드나 환경변수는 없습니다.
- 권한은 로그인·토큰 갱신 응답의 `user.role`과 프로필 응답의 `role`에 그대로 나갑니다.

## 권한별 동작

| 권한 | 백엔드 | 웹 분석(Amplitude) |
|---|---|---|
| `USER` | 일반 API | 운영 키(`VITE_PROD_AMPLITUDE_API_KEY`) |
| `TESTER` | 일반 API. `@Roles('USER')` 검사도 통과(`custom-role.guard.ts`). 관리자 API는 불가 | 개발 키(`VITE_DEV_AMPLITUDE_API_KEY`) |
| `ADMIN` | 일반 API + `@Roles('ADMIN')` API 5개(`/adminAuth/signup`·`/adminAuth/subscriptionCodes`·`/adminAuth/subscriptionCodes/bulk`, `/home/importMenusCsv`·`/home/importWorkoutsCsv`) | 개발 키 |

- 인증(`AuthGuard`)은 JWT의 `id`·`email`로 DB 사용자를 매번 다시 읽습니다. 그래서 권한을 바꾸면 기존 토큰으로도 다음 요청부터 바뀐 권한이 적용됩니다.
- 웹(`apps/web/src/shared/analytics/analytics.ts`)은 `role`이 `USER`가 아니면 Amplitude 개발 키로 이벤트를 보냅니다. 사용자 속성 `is_test_user`도 `role !== 'USER'`로 정하고(`analyticsUserProperties.ts`), Sentry에는 `user_role` 태그를 붙입니다(`shared/monitoring/sentry.ts`).
  - 로그인한 상태로 앱을 연 테스터·팀 계정의 활동은 운영 분석 프로젝트로 가지 않습니다.
  - 예외가 있습니다. 가입 중처럼 아직 사용자가 없는 화면에서는 운영 키로 초기화합니다(로컬 개발 서버에서 띄운 웹만 개발 키). 키는 초기화할 때 한 번만 정해집니다. 그래서 같은 세션 안에서 나중에 역할이 `ADMIN`·`TESTER`로 확인돼도, 그 세션의 이벤트는 계속 운영 프로젝트로 갑니다(`initializeAnalyticsIfReady`).
  - 그래서 운영 분석에서도 `is_test_user = true`(또는 `role`)로 거르는 조건은 유지합니다.
- 백엔드는 Amplitude에 직접 보내지 않습니다.
- 권한과 구독은 서로 상관없습니다. 권한을 바꿔도 구독이나 구독 코드가 생기지 않습니다.

## 지금 계정 현황 (2026-12-12, 운영 DB 읽기 전용 조회)

| 권한 | 계정 수 |
|---|---|
| `ADMIN` | 9 |
| `USER` | 91 |
| `TESTER` | 0 |

- 예전에 테스터로 지정했던 계정(ID 6, 113)은 지금 운영 DB에 없습니다.
- 팀원 계정은 `ADMIN`입니다.
  - 카카오·Apple로 가입할 때 이메일이 `auth.service.ts`의 `AUTO_ADMIN_EMAILS`에 있으면 `ADMIN`으로 만들어집니다(`resolveSignUpRoleByEmail`).
  - 이미 가입한 계정은 DB에서 `authorityRole`을 바꿉니다.
- 운영 확인(배포·DB 전환 뒤 API 확인 등)은 지금 팀 `ADMIN` 계정으로 합니다. 예: #13 전환 확인.

## 테스터 지정·해제

- 데이터만 바꾸면 됩니다. 스키마 변경이나 마이그레이션은 필요 없습니다.
- 운영 DB 쓰기이므로 사용자 승인을 받고 메인 체크아웃에서 합니다.

```sql
-- 먼저 authority에 TESTER 행이 있는지 본다(2026-12-12 운영에는 있음: ADMIN·TESTER·USER).
-- 시드는 마이그레이션에 없어서 새로 만든 DB에는 없을 수 있다. 없으면 FK 오류가 나므로 먼저 넣는다.
SELECT role FROM authority;
-- INSERT INTO authority (role) VALUES ('TESTER');   -- 없을 때만

-- 지정(PostgreSQL, 운영). 해제는 'USER'로 되돌린다
UPDATE "user" SET "authorityRole" = 'TESTER' WHERE id = <사용자 id>;
```

- 앱(모바일)은 `role`로 화면을 나누지 않습니다. 예외로 관리자 로그인 화면은 `ADMIN`만 통과시키지만, 관리자 로그인 API는 지금 비활성화돼 있습니다.
- 그래서 `TESTER`는 앱에서 일반 사용자와 똑같이 보입니다.
