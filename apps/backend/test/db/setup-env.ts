// DB_TYPE을 DB_TEST_TYPE으로 고정한다(엔티티 컬럼 타입이 이 값으로 정해진다). 반드시 맨 앞에 둔다.
import './pin-db-type';

// 테스트 파일마다 모듈을 불러오기 전에 돈다(jest setupFiles).
// 모듈들이 import될 때 dotenv.config()로 apps/backend/.env를 읽지만 이미 있는 값은 덮지 않으므로,
// 여기서 정한 값이 .env보다 우선한다. 외부 호출로 이어질 수 있는 설정은 끈다.

if (new Date().getTimezoneOffset() !== 0) {
  throw new Error(
    'Node 시간대가 UTC가 아닙니다. TZ=UTC로 실행하세요(make backend-db-test가 넘긴다)',
  );
}

// 테스트가 직접 서명하는 JWT의 비밀값. JwtStrategy가 생성될 때 읽는다.
process.env.ACCESS_SECRET = 'db-test-access-secret';
// 벡터 검색(PostgreSQL 사이드카)은 쓰지 않는다. Gemini·S3는 테스트 앱에서 Fake로 바꾼다.
process.env.VECTOR_SEARCH_ENABLED = 'false';
// 카카오·Apple passport 전략은 생성될 때 clientID 등이 비어 있으면 실패한다. 호출하지 않으므로 아무 값이면 된다.
for (const name of [
  'KAKAO_CLIENT_ID',
  'KAKAO_REDIRECT_URI',
  'APPLE_CLIENT_ID',
  'APPLE_TEAM_ID',
  'APPLE_KEY_ID',
  'APPLE_PRIVATE_KEY',
  'APPLE_CALLBACK_URL',
]) {
  process.env[name] ||= 'db-test-unused';
}
