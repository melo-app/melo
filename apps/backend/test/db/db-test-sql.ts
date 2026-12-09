import { DataSource } from 'typeorm';
import { DB_TEST_TYPE } from './pin-db-type';

// 날짜 통합 테스트의 raw SQL을 두 DB에서 같은 문장으로 쓰기 위한 helper(#80).
// 테스트 SQL은 MySQL 문법으로 쓰되 식별자는 모두 백틱으로 감싼다. PostgreSQL에서는
//   - 백틱 `x` → 큰따옴표 "x"(따옴표 없는 식별자는 소문자로 바뀌어 userId 같은 컬럼을 못 찾는다)
//   - 자리표시자 ? → $1, $2, ...
// 로 바꾼다. 작은따옴표 문자열 안은 건드리지 않는다.
export function sql(text: string): string {
  if (DB_TEST_TYPE === 'mysql') return text;
  let out = '';
  let index = 0;
  let inString = false;
  for (const char of text) {
    if (char === "'") {
      inString = !inString;
      out += char;
    } else if (inString) {
      out += char;
    } else if (char === '`') {
      out += '"';
    } else if (char === '?') {
      index += 1;
      out += `$${index}`;
    } else {
      out += char;
    }
  }
  return out;
}

/** INSERT 한 행을 넣고 새 id를 돌려준다(MySQL insertId, PostgreSQL RETURNING id). */
export async function insertReturningId(
  dataSource: DataSource,
  text: string,
  params: unknown[] = [],
): Promise<number> {
  if (DB_TEST_TYPE === 'postgres') {
    const rows: Array<{ id: number }> = await dataSource.query(
      `${sql(text)} RETURNING "id"`,
      params,
    );
    return Number(rows[0].id);
  }
  const result = await dataSource.query(text, params);
  return Number(result.insertId);
}

/**
 * DB에 저장된 원시 값을 문자열로 읽는다. 드라이버(mysql2·pg)는 DATETIME·TIMESTAMP·DATE를 JS Date로 바꾸므로
 * 날짜 컬럼은 SQL에서 문자열을 만들어 넘긴다(예: rawDateTime('`date`')). 두 DB 모두 'YYYY-MM-DD HH:MM:SS.ffffff'.
 */
export function rawDateTime(column: string): string {
  return DB_TEST_TYPE === 'postgres'
    ? `to_char(${column}, 'YYYY-MM-DD HH24:MI:SS.US')`
    : `DATE_FORMAT(${column}, '%Y-%m-%d %H:%i:%s.%f')`;
}

export function rawDate(column: string): string {
  return DB_TEST_TYPE === 'postgres'
    ? `to_char(${column}, 'YYYY-MM-DD')`
    : `DATE_FORMAT(${column}, '%Y-%m-%d')`;
}
