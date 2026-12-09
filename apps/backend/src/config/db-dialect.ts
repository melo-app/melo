import { ENTITY_DB_TYPE } from './db-column-types';

// 쿼리 문법이 두 DB에서 다른 곳에 쓰는 helper(#80). MySQL에서는 원래 코드의 값을 글자 그대로 돌려준다.
// DB 종류는 엔티티와 같은 값(ENTITY_DB_TYPE = DB_TYPE)이다.

const isPostgres = ENTITY_DB_TYPE === 'postgres';

/**
 * find 옵션의 pessimistic_write 잠금. MySQL은 원래대로 { mode: 'pessimistic_write' }(조인된 행까지 FOR UPDATE).
 * PostgreSQL은 outer join(eager 관계·relations)이 붙은 쿼리에 FOR UPDATE를 걸 수 없어
 * "FOR UPDATE OF <메인 테이블>"로 메인 행만 잠근다. 잠그는 목적(같은 행을 다루는 동시 요청을 줄 세우기)은 메인 행 잠금으로 충분하다.
 * @param table 메인 엔티티의 테이블 이름(예: 'meal', 'user')
 */
export function pessimisticWriteLock(table: string): {
  mode: 'pessimistic_write';
  tables?: string[];
} {
  return isPostgres
    ? { mode: 'pessimistic_write', tables: [table] }
    : { mode: 'pessimistic_write' };
}

/**
 * 문자열로 쓰는 camelCase 식별자(select 문자열의 'expr AS alias' 별칭, raw SQL의 userId 같은 컬럼).
 * PostgreSQL은 따옴표 없는 식별자를 소문자로 바꿔(ownerUserId → owneruserid) 결과 키가 달라지거나 컬럼을 못 찾으므로
 * 따옴표로 감싼다. MySQL은 백틱(따옴표 없을 때와 같은 뜻). select(expr, alias)·alias.property는 TypeORM이 감싸므로 필요 없다.
 */
export function quoteIdentifier(name: string): string {
  return isPostgres ? `"${name}"` : `\`${name}\``;
}

/**
 * 날짜·시각 식의 날짜 부분. MySQL은 원래 쓰던 DATE(expr), PostgreSQL은 CAST(expr AS DATE).
 * 둘 다 시간대 없는 값(DATETIME·timestamp)의 날짜 부분을 그대로 자른다(세션 시간대 영향 없음).
 */
export function dateOf(expression: string): string {
  return isPostgres ? `CAST(${expression} AS DATE)` : `DATE(${expression})`;
}
