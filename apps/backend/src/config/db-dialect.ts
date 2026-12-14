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

// ---- 대소문자를 무시하는 문자열 조건(#95) ----
// PostgreSQL의 문자열 컬럼은 citext라(db-column-types.ts) `col LIKE :p`·`col = :p`가 행마다 소문자 변환을 하고,
// LIKE는 어떤 인덱스도 쓰지 못한다. 아래 helper는 PostgreSQL에서 같은 행을 찾으면서 인덱스를 쓰는 text 식으로 바꾼다.
// MySQL에서는 원래 조건과 바인딩을 그대로 돌려준다.
// 인덱스 식은 여기서 만드는 식과 글자가 아니라 뜻이 같아야 쓰인다: CAST(col AS text), LOWER(CAST(col AS text)).
// 식을 바꾸면 src/migrations-postgres의 IDX_menu_*_trgm·IDX_menu_*_lower도 바꾼다.

/** 쿼리 빌더의 where(...condition)·andWhere·orWhere에 펼쳐 넘기는 [조건, 바인딩]. */
export type WhereCondition = [
  condition: string,
  parameters: Record<string, unknown>,
];

// 대소문자가 있는 문자. U+0307(결합용 윗점)은 'İ'를 소문자로 바꿀 때 나오므로 함께 넣는다.
const CASED_CHARACTER = /[\p{Changes_When_Casemapped}\u0307]/u;
const NON_ASCII_CASED_CHARACTER =
  /(?![A-Za-z])[\p{Changes_When_Casemapped}\u0307]/u;

const asText = (expression: string): string => `CAST(${expression} AS text)`;
const asLowerText = (expression: string): string =>
  `LOWER(${asText(expression)})`;

/**
 * 부분 일치(`%키워드%`). PostgreSQL에서는 trigram GIN 인덱스(IDX_menu_*_trgm)를 쓴다.
 *   - 대소문자가 없는 패턴(한글·숫자·기호): text LIKE. 이런 문자는 소문자로 바꿔도 생기거나 없어지지 않아 결과가 같고,
 *     소문자 변환이 없어 인덱스를 쓰지 못할 때(1~2글자 검색어)도 빠르다
 *   - 영문(ASCII)이 섞인 패턴: text ILIKE
 *   - 그 밖의 대소문자 문자(그리스 문자·'İ' 등): citext LIKE 그대로. pg_trgm(libc)과 ILIKE(DB 로케일 ICU)의
 *     소문자 변환이 다를 수 있어, 인덱스를 쓰면 결과에서 빠지는 행이 생길 수 있다
 * @param column 쿼리 빌더의 alias.property(예: 'menu.name')
 */
export function containsIgnoreCase(
  column: string,
  parameterName: string,
  pattern: string,
): WhereCondition {
  const parameters = { [parameterName]: pattern };
  if (!isPostgres || NON_ASCII_CASED_CHARACTER.test(pattern)) {
    return [`${column} LIKE :${parameterName}`, parameters];
  }
  const operator = CASED_CHARACTER.test(pattern) ? 'ILIKE' : 'LIKE';
  return [`${asText(column)} ${operator} :${parameterName}`, parameters];
}

/**
 * 접두 일치(`키워드(%`). PostgreSQL에서는 LOWER 식의 btree 인덱스(IDX_menu_name_lower)를 쓴다.
 * citext LIKE도 양쪽을 DB 로케일로 소문자로 바꿔 비교하므로 결과가 같다.
 * 인덱스는 첫 와일드카드(%·_) 앞까지만 쓰므로, 패턴 앞쪽 고정 문구의 _는 likeLiteral로 감싼다.
 */
export function startsWithIgnoreCase(
  column: string,
  parameterName: string,
  pattern: string,
): WhereCondition {
  return [
    isPostgres
      ? `${asLowerText(column)} LIKE ${asLowerText(`:${parameterName}`)}`
      : `${column} LIKE :${parameterName}`,
    { [parameterName]: pattern },
  ];
}

/** 정확 일치. PostgreSQL에서는 LOWER 식 인덱스(IDX_menu_*_lower)를 쓴다. */
export function equalsIgnoreCase(
  column: string,
  parameterName: string,
  value: string,
): WhereCondition {
  return [
    isPostgres
      ? `${asLowerText(column)} = ${asLowerText(`:${parameterName}`)}`
      : `${column} = :${parameterName}`,
    { [parameterName]: value },
  ];
}

/** 여러 값 중 하나와 정확 일치. PostgreSQL은 값마다 LOWER를 씌워야 해서 바인딩을 이름0, 이름1, ...로 나눈다. */
export function inIgnoreCase(
  column: string,
  parameterName: string,
  values: string[],
): WhereCondition {
  if (!isPostgres) {
    return [`${column} IN (:...${parameterName})`, { [parameterName]: values }];
  }
  const names = values.map((_, index) => `${parameterName}${index}`);
  return [
    `${asLowerText(column)} IN (${names.map((name) => asLowerText(`:${name}`)).join(', ')})`,
    Object.fromEntries(names.map((name, index) => [name, values[index]])),
  ];
}

/**
 * LIKE 패턴 안의 고정 문구. PostgreSQL에서는 %·_·역슬래시를 글자 그대로 보게 이스케이프해 접두 인덱스를 쓸 수 있게 한다.
 * MySQL은 원래 패턴을 유지하려고 그대로 돌려준다.
 */
export function likeLiteral(text: string): string {
  return isPostgres ? text.replace(/[\\%_]/g, '\\$&') : text;
}

/**
 * 값을 묶거나(GROUP BY) 빈 문자열과 비교할 때 쓰는, 대소문자를 구분하는 문자열 식(#98).
 * PostgreSQL에서 citext로 묶으면 행을 정렬하면서 비교할 때마다 소문자로 바꿔 menu 전체(27만 행)에서 1초가 넘는다.
 * 대소문자만 다른 값이 따로 나와도 되는 곳에만 쓴다. MySQL은 원래 컬럼 그대로라 여전히 대소문자를 구분하지 않는다.
 */
export function caseSensitiveText(column: string): string {
  return isPostgres ? asText(column) : column;
}
