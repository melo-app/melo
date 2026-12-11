import { createHash } from 'crypto';

// MySQL ↔ PostgreSQL 데이터 이전·검증(#81)의 순수 함수 모음. DB에 붙지 않아 단위 테스트(db-transfer-core.spec.ts)로 고정한다.
//
// 스키마는 두 DB 모두 마이그레이션이 만든 것을 그대로 쓴다(MySQL: src/migrations, PostgreSQL: baseline).
// 스크립트는 스키마를 만들거나 고치지 않고 행만 옮긴다. 그래서 컬럼 종류는 두 DB의 information_schema에서 읽어
// 아래 ColumnKind로 맞추고, 값 변환·비교는 "두 쪽 종류의 짝"(pairKind)으로 정한다.

export type DbKind = 'mysql' | 'postgres';

/** 값 변환·비교에 쓰는 컬럼 종류. 타입 대응은 src/config/db-column-types.ts 머리 주석과 같다. */
export type ColumnKind =
  | 'integer'
  | 'boolean'
  | 'decimal'
  | 'float'
  | 'double'
  | 'string'
  | 'json'
  | 'date'
  | 'datetime';

export type ColumnInfo = {
  name: string;
  kind: ColumnKind;
  nullable: boolean;
  /** 값이 들어갈 수 있는 한도. MySQL만 채운다(역방향 이전 사전 점검). */
  limit?: ColumnLimit;
};

/**
 * MySQL 컬럼의 값 한도. PostgreSQL은 문자열이 `citext`(길이 제한 없음)이고 정수가 `smallint` 이상이라,
 * PostgreSQL을 쓰는 동안 들어온 값이 MySQL로 되옮길 때(되돌리기 B) strict 모드에서 거부될 수 있다.
 */
export type ColumnLimit =
  | { type: 'chars'; max: number } // varchar·char: 글자 수
  | { type: 'bytes'; max: number } // text 계열: 바이트 수(utf8mb4)
  | { type: 'integer'; min: string; max: string };

const MYSQL_INTEGER_BITS: Record<string, number> = {
  tinyint: 8,
  smallint: 16,
  mediumint: 24,
  int: 32,
  bigint: 64,
};

/** MySQL information_schema.COLUMNS 값 → 값 한도. 한도가 없거나 따질 필요가 없는 타입은 undefined. */
export function mysqlColumnLimit(column: {
  dataType: string;
  columnType: string;
  maxChars: number | string | null;
  maxBytes: number | string | null;
}): ColumnLimit | undefined {
  const dataType = column.dataType.toLowerCase();
  const bits = MYSQL_INTEGER_BITS[dataType];
  if (bits !== undefined) {
    const unsigned = /\bunsigned\b/i.test(column.columnType);
    const span = 2n ** BigInt(bits);
    return unsigned
      ? { type: 'integer', min: '0', max: String(span - 1n) }
      : {
          type: 'integer',
          min: String(-(span / 2n)),
          max: String(span / 2n - 1n),
        };
  }
  if ((dataType === 'varchar' || dataType === 'char') && column.maxChars) {
    return { type: 'chars', max: Number(column.maxChars) };
  }
  if (dataType.endsWith('text') && column.maxBytes) {
    return { type: 'bytes', max: Number(column.maxBytes) };
  }
  return undefined;
}

/** PostgreSQL에서 그 한도를 넘는 행을 고르는 WHERE 조건(ident는 따옴표 친 컬럼). */
export function postgresOverLimitCondition(
  ident: string,
  limit: ColumnLimit,
): string {
  switch (limit.type) {
    case 'chars':
      return `char_length(${ident}::text) > ${limit.max}`;
    case 'bytes':
      return `octet_length(${ident}::text) > ${limit.max}`;
    case 'integer':
      return `(${ident} < ${limit.min} OR ${ident} > ${limit.max})`;
  }
}

export function describeLimit(limit: ColumnLimit): string {
  switch (limit.type) {
    case 'chars':
      return `${limit.max}자`;
    case 'bytes':
      return `${limit.max}바이트`;
    case 'integer':
      return `${limit.min}~${limit.max}`;
  }
}

export type TableInfo = {
  name: string;
  columns: ColumnInfo[];
  primaryKey: string[];
};

/** table이 refTable을 참조한다(table의 행은 refTable 행보다 나중에 넣어야 한다). */
export type TableReference = { table: string; refTable: string };

// 한쪽 DB에만 있는 테이블 중 옮기지 않는 것. 그 밖의 차이는 스키마가 어긋난 것이므로 멈춘다.
// - migrations: MySQL 마이그레이션 기록. PostgreSQL은 baseline 기록(migrations_postgres)을 따로 갖는다.
// - profile_inquiry: 엔티티 없는 MySQL 옛 테이블(코드가 쓰지 않음, baseline에 없음. PR #84 인계).
export const MYSQL_ONLY_TABLES: readonly string[] = [
  'migrations',
  'profile_inquiry',
];
export const POSTGRES_ONLY_TABLES: readonly string[] = ['migrations_postgres'];

export function onlyTablesOf(kind: DbKind): readonly string[] {
  return kind === 'mysql' ? MYSQL_ONLY_TABLES : POSTGRES_ONLY_TABLES;
}

/** MySQL information_schema.COLUMNS.DATA_TYPE → ColumnKind. 지원하지 않는 타입이면 멈춘다. */
export function mysqlColumnKind(dataType: string): ColumnKind {
  switch (dataType.toLowerCase()) {
    case 'tinyint':
    case 'smallint':
    case 'mediumint':
    case 'int':
    case 'bigint':
      return 'integer';
    case 'decimal':
      return 'decimal';
    case 'float':
      return 'float';
    case 'double':
      return 'double';
    case 'char':
    case 'varchar':
    case 'tinytext':
    case 'text':
    case 'mediumtext':
    case 'longtext':
    case 'enum':
      return 'string';
    case 'json':
      return 'json';
    case 'date':
      return 'date';
    case 'datetime':
      return 'datetime';
    default:
      throw new Error(
        `이전 스크립트가 다루지 않는 MySQL 타입입니다: ${dataType}`,
      );
  }
}

/** PostgreSQL information_schema.columns의 data_type·udt_name → ColumnKind. */
export function postgresColumnKind(
  dataType: string,
  udtName: string,
): ColumnKind {
  switch (dataType.toLowerCase()) {
    case 'smallint':
    case 'integer':
    case 'bigint':
      return 'integer';
    case 'boolean':
      return 'boolean';
    case 'numeric':
      return 'decimal';
    case 'real':
      return 'float';
    case 'double precision':
      return 'double';
    case 'character varying':
    case 'character':
    case 'text':
      return 'string';
    case 'json':
    case 'jsonb':
      return 'json';
    case 'date':
      return 'date';
    case 'timestamp without time zone':
      return 'datetime';
    case 'user-defined':
      if (udtName === 'citext') return 'string';
      break;
  }
  // timestamptz는 세션 시간대로 값이 바뀌므로 baseline에 없다(#80 결정 3). 생기면 변환 규칙부터 정한다.
  throw new Error(
    `이전 스크립트가 다루지 않는 PostgreSQL 타입입니다: ${dataType}(${udtName})`,
  );
}

/**
 * 같은 컬럼의 두 DB 종류를 하나로 맞춘다. MySQL `tinyint`(boolean 엔티티)는 PostgreSQL `boolean`과 짝이다.
 * 짝이 없으면(스키마가 어긋남) 멈춘다.
 */
export function pairKind(a: ColumnKind, b: ColumnKind): ColumnKind {
  if (a === b) return a;
  const set = new Set([a, b]);
  if (set.has('integer') && set.has('boolean')) return 'boolean';
  throw new Error(`컬럼 종류가 맞지 않습니다: ${a} ↔ ${b}`);
}

export type TablePlan = {
  name: string;
  /** 두 DB에 모두 있는 컬럼. 이름 순서는 source 기준. */
  columns: Array<{
    name: string;
    kind: ColumnKind;
    source: ColumnKind;
    target: ColumnKind;
    /** 대상 컬럼의 값 한도(대상이 MySQL일 때만). */
    targetLimit?: ColumnLimit;
  }>;
  primaryKey: string[];
};

/**
 * 두 스키마를 비교해 옮길 테이블·컬럼 목록을 만든다. 한쪽에만 있는 테이블은 onlyTablesOf에 있을 때만 건너뛰고,
 * 컬럼 이름이 하나라도 다르거나 기본 키가 다르면 모든 문제를 모아 멈춘다(일부만 옮기지 않는다).
 */
export function planTables(
  source: { kind: DbKind; tables: TableInfo[] },
  target: { kind: DbKind; tables: TableInfo[] },
): TablePlan[] {
  const problems: string[] = [];
  const targetByName = new Map(target.tables.map((t) => [t.name, t]));
  const sourceNames = new Set(source.tables.map((t) => t.name));
  const plans: TablePlan[] = [];

  for (const table of target.tables) {
    if (
      !sourceNames.has(table.name) &&
      !onlyTablesOf(target.kind).includes(table.name)
    ) {
      problems.push(`${target.kind}에만 있는 테이블: ${table.name}`);
    }
  }

  for (const sourceTable of [...source.tables].sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const targetTable = targetByName.get(sourceTable.name);
    if (!targetTable) {
      if (!onlyTablesOf(source.kind).includes(sourceTable.name)) {
        problems.push(`${source.kind}에만 있는 테이블: ${sourceTable.name}`);
      }
      continue;
    }
    if (onlyTablesOf(source.kind).includes(sourceTable.name)) {
      problems.push(
        `${source.kind} 전용으로 정한 테이블이 ${target.kind}에도 있습니다: ${sourceTable.name}`,
      );
      continue;
    }

    const targetColumns = new Map(targetTable.columns.map((c) => [c.name, c]));
    const sourceColumnNames = new Set(sourceTable.columns.map((c) => c.name));
    const columns: TablePlan['columns'] = [];
    for (const column of sourceTable.columns) {
      const targetColumn = targetColumns.get(column.name);
      if (!targetColumn) {
        problems.push(
          `${sourceTable.name}.${column.name}: ${target.kind}에 없는 컬럼`,
        );
        continue;
      }
      try {
        columns.push({
          name: column.name,
          kind: pairKind(column.kind, targetColumn.kind),
          source: column.kind,
          target: targetColumn.kind,
          ...(targetColumn.limit ? { targetLimit: targetColumn.limit } : {}),
        });
      } catch (error) {
        problems.push(
          `${sourceTable.name}.${column.name}: ${(error as Error).message}`,
        );
      }
    }
    for (const column of targetTable.columns) {
      if (!sourceColumnNames.has(column.name)) {
        problems.push(
          `${sourceTable.name}.${column.name}: ${source.kind}에 없는 컬럼`,
        );
      }
    }
    if (sourceTable.primaryKey.join(',') !== targetTable.primaryKey.join(',')) {
      problems.push(
        `${sourceTable.name}: 기본 키가 다릅니다(${sourceTable.primaryKey.join(',')} ↔ ${targetTable.primaryKey.join(',')})`,
      );
    }
    if (sourceTable.primaryKey.length === 0) {
      problems.push(
        `${sourceTable.name}: 기본 키가 없습니다(행을 비교할 수 없음)`,
      );
    }
    plans.push({
      name: sourceTable.name,
      columns,
      primaryKey: sourceTable.primaryKey,
    });
  }

  if (problems.length > 0) {
    throw new Error(
      `두 DB 스키마가 맞지 않아 멈춥니다:\n- ${problems.join('\n- ')}`,
    );
  }
  return plans;
}

/**
 * 외래 키 순서: 참조되는 테이블을 먼저 넣는다(Kahn 위상 정렬, 같은 단계는 이름순).
 * 자기 참조는 행 순서까지 맞춰야 해서 지원하지 않는다(baseline에 없음). 순환이 있으면 멈춘다.
 */
export function orderTablesByReferences(
  tables: string[],
  references: TableReference[],
): string[] {
  const names = new Set(tables);
  const dependsOn = new Map<string, Set<string>>(
    tables.map((t) => [t, new Set()]),
  );
  for (const ref of references) {
    if (!names.has(ref.table) || !names.has(ref.refTable)) continue;
    if (ref.table === ref.refTable) {
      throw new Error(
        `자기 참조 외래 키는 이전 스크립트가 다루지 않습니다: ${ref.table}`,
      );
    }
    dependsOn.get(ref.table).add(ref.refTable);
  }

  const ordered: string[] = [];
  const done = new Set<string>();
  while (ordered.length < tables.length) {
    const ready = tables
      .filter(
        (t) => !done.has(t) && [...dependsOn.get(t)].every((d) => done.has(d)),
      )
      .sort();
    if (ready.length === 0) {
      const left = tables.filter((t) => !done.has(t)).sort();
      throw new Error(
        `외래 키 순환이 있어 적재 순서를 정할 수 없습니다: ${left.join(', ')}`,
      );
    }
    for (const t of ready) {
      ordered.push(t);
      done.add(t);
    }
  }
  return ordered;
}

// ---- 값 변환 ----
//
// 원본 값은 드라이버가 문자열 그대로 주도록 연결을 연다(db-transfer-db.ts):
// - MySQL(mysql2): dateStrings, decimal·bigint는 문자열, JSON은 jsonStrings로 원문, FLOAT는 SELECT에서 CAST(… AS DOUBLE)
// - PostgreSQL(pg): date·timestamp·numeric·int8·json·jsonb는 원문 문자열
// 그래서 날짜는 시간대 변환 없이 벽시계 값 그대로 옮겨진다(두 DB 모두 시간대 없는 타입, #80 결정 3).

const ZERO_DATE = /^0000-00-00/;

export class TransferValueError extends Error {}

/** 원본 값 하나를 대상 DB에 넣을 파라미터로 바꾼다. 오류 메시지에 값은 넣지 않는다(개인정보). */
export function convertValue(
  value: unknown,
  column: { kind: ColumnKind; source: ColumnKind; target: ColumnKind },
  targetDb: DbKind,
): unknown {
  if (value === null || value === undefined) return null;

  switch (column.kind) {
    case 'boolean': {
      const truth = booleanOf(value);
      if (truth === undefined) {
        throw new TransferValueError(
          'boolean 컬럼에 0·1(true·false)이 아닌 값이 있습니다',
        );
      }
      if (column.target === 'boolean') return truth;
      return truth ? 1 : 0;
    }
    case 'integer':
    case 'decimal':
      return typeof value === 'number' ? value : String(value);
    case 'float':
    case 'double': {
      const n = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(n)) {
        throw new TransferValueError('실수 컬럼에 유한하지 않은 값이 있습니다');
      }
      return n;
    }
    case 'string': {
      const s = String(value);
      if (targetDb === 'postgres' && s.includes('\u0000')) {
        throw new TransferValueError(
          'PostgreSQL 문자열에 넣을 수 없는 NUL 문자가 있습니다',
        );
      }
      return s;
    }
    case 'json':
      // 원문 JSON 문자열을 그대로 넘긴다(jsonb가 정규화한다). 객체로 왔으면(드라이버 설정이 다를 때) 직렬화한다.
      return typeof value === 'string' ? value : JSON.stringify(value);
    case 'date':
    case 'datetime': {
      const s = String(value);
      if (ZERO_DATE.test(s)) {
        throw new TransferValueError(
          '0000-00-00 날짜가 있습니다(PostgreSQL에 넣을 수 없음)',
        );
      }
      return s;
    }
  }
}

function booleanOf(value: unknown): boolean | undefined {
  if (
    value === true ||
    value === 1 ||
    value === '1' ||
    value === 't' ||
    value === 'true'
  ) {
    return true;
  }
  if (
    value === false ||
    value === 0 ||
    value === '0' ||
    value === 'f' ||
    value === 'false'
  ) {
    return false;
  }
  return undefined;
}

// ---- 비교용 정규화 ----

/** '10.50' → '10.5', '-0.00' → '0', '+3' → '3'. 정밀도는 바꾸지 않는다(문자열 처리). */
export function normalizeDecimal(value: string): string {
  let s = value.trim();
  let negative = false;
  if (s.startsWith('+')) s = s.slice(1);
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  }
  let [intPart, fracPart = ''] = s.split('.');
  intPart = intPart.replace(/^0+(?=\d)/, '');
  fracPart = fracPart.replace(/0+$/, '');
  if (intPart === '') intPart = '0';
  const body = fracPart ? `${intPart}.${fracPart}` : intPart;
  if (body === '0') return '0';
  return negative ? `-${body}` : body;
}

/** 'YYYY-MM-DD HH:MM:SS.120000' → 'YYYY-MM-DD HH:MM:SS.12', '.000000'·'T' 구분자 정리. */
export function normalizeDateTime(value: string): string {
  const s = value.trim().replace('T', ' ');
  const match = s.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\.(\d+))?$/);
  if (!match) return s;
  const frac = (match[2] ?? '').replace(/0+$/, '');
  return frac ? `${match[1]}.${frac}` : match[1];
}

/** JSON 값을 키 정렬 문자열로(jsonb는 키 순서·공백을 바꾼다). */
export function canonicalJson(value: unknown): string {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  return stableStringify(parsed);
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys
      .map(
        (k) =>
          `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`,
      )
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 두 DB에서 읽은 값을 같은 문자열로 맞춘다. null은 null. */
export function canonicalValue(
  value: unknown,
  kind: ColumnKind,
): string | null {
  if (value === null || value === undefined) return null;
  switch (kind) {
    case 'boolean': {
      const truth = booleanOf(value);
      return truth === undefined ? `?${String(value)}` : truth ? 't' : 'f';
    }
    case 'integer':
      return normalizeDecimal(String(value));
    case 'decimal':
      return normalizeDecimal(String(value));
    case 'float':
      // 두 DB 모두 4바이트 실수(MySQL float, PostgreSQL real). 같은 float32 값인지 본다.
      return String(Math.fround(Number(value)));
    case 'double':
      return String(Number(value));
    case 'string':
      return String(value);
    case 'json':
      return canonicalJson(value);
    case 'date':
      return String(value).trim().slice(0, 10);
    case 'datetime':
      return normalizeDateTime(String(value));
  }
}

export function canonicalRow(
  row: Record<string, unknown>,
  columns: Array<{ name: string; kind: ColumnKind }>,
): Array<string | null> {
  return columns.map((c) => canonicalValue(row[c.name], c.kind));
}

/** 행 단위 해시를 순서대로 이어 붙이는 테이블 해시. */
export class TableHasher {
  private readonly hash = createHash('sha256');
  private rows = 0;
  private result: { rows: number; sha256: string } | undefined;

  add(canonical: Array<string | null>): void {
    if (this.result) throw new Error('digest() 뒤에는 행을 더할 수 없습니다');
    this.hash.update(JSON.stringify(canonical));
    this.hash.update('\n');
    this.rows += 1;
  }

  digest(): { rows: number; sha256: string } {
    this.result ??= { rows: this.rows, sha256: this.hash.digest('hex') };
    return this.result;
  }
}

/** 숫자 합계 비교. 정수·decimal은 문자열로 정확히, 실수는 상대 오차 1e-9 안에서 같다고 본다. */
export function sumsEqual(
  a: string | null,
  b: string | null,
  kind: ColumnKind,
): boolean {
  if (a === null || b === null) return a === b;
  if (kind === 'float' || kind === 'double') {
    const x = Number(a);
    const y = Number(b);
    if (x === y) return true;
    return Math.abs(x - y) <= 1e-9 * Math.max(Math.abs(x), Math.abs(y));
  }
  return normalizeDecimal(a) === normalizeDecimal(b);
}

/** 한 번에 넣을 행 수. PostgreSQL 파라미터 한도(65535) 안에서 최대 1000행. */
export function insertBatchSize(columnCount: number): number {
  return Math.max(
    1,
    Math.min(1000, Math.floor(60000 / Math.max(1, columnCount))),
  );
}

/**
 * DB 오류를 출력해도 되는 형태로 줄인다. 드라이버 메시지에는 값이 들어갈 수 있어(`Duplicate entry 'x'`,
 * `invalid input syntax for type json: "x"`) 따옴표 안을 가리고, 이름 정보(SQLSTATE·제약·컬럼)만 덧붙인다.
 */
export function describeDbError(error: unknown): string {
  const e = error as {
    message?: string;
    code?: string;
    errno?: number;
    constraint?: string;
    column?: string;
    table?: string;
  };
  // 값 안에 따옴표가 있으면(O'Brien) 따옴표 쌍으로는 경계를 알 수 없으므로 첫 따옴표부터 끝까지 가린다.
  // 이름(제약·컬럼)은 아래 code·table·column·constraint 필드로 따로 남는다.
  const message = String(e?.message ?? error).replace(/["'`][\s\S]*$/, '…');
  const parts = [
    e?.code ? `code ${e.code}` : '',
    e?.errno ? `errno ${e.errno}` : '',
    e?.table ? `table ${e.table}` : '',
    e?.column ? `column ${e.column}` : '',
    e?.constraint ? `constraint ${e.constraint}` : '',
  ].filter(Boolean);
  return parts.length > 0 ? `${message} (${parts.join(', ')})` : message;
}

/** CLI 마지막 오류 출력: 스크립트가 만든 오류(이름·개수만 담음)는 그대로, 드라이버 오류(code·errno 있음)는 값을 가린다. */
export function failureMessage(error: unknown): string {
  const e = error as { code?: unknown; errno?: unknown; message?: string };
  if (e && (e.code !== undefined || e.errno !== undefined))
    return describeDbError(error);
  return String(e?.message ?? error);
}

export function quoteIdent(kind: DbKind, name: string): string {
  if (kind === 'mysql') return `\`${name.replace(/`/g, '``')}\``;
  return `"${name.replace(/"/g, '""')}"`;
}
