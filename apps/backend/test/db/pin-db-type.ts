import { DbType, resolveDbType } from '../../src/config/db-type';

// 날짜 통합 테스트가 붙을 DB 종류(#80). DB_TEST_TYPE=mysql|postgres, 기본 mysql.
// 엔티티 컬럼 타입(src/config/db-column-types.ts)은 엔티티를 불러올 때 DB_TYPE으로 정해진다. 그래서 이 모듈을
// 엔티티보다 먼저 불러(db-test-config.ts·global-setup.ts·setup-env.ts의 첫 import) DB_TYPE을 테스트 값으로 고정한다.
// 앱 .env의 DB_TYPE은 쓰지 않는다(테스트는 DB_TEST_*만 쓴다, #79 결정).
export const DB_TEST_TYPE: DbType = resolveDbType({
  DB_TYPE: process.env.DB_TEST_TYPE,
});

process.env.DB_TYPE = DB_TEST_TYPE;
