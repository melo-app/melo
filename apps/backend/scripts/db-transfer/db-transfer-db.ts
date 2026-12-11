import { readFileSync } from 'fs';
import { homedir, userInfo } from 'os';
import { join } from 'path';
import * as mysql from 'mysql2/promise';
import { Client, types as pgTypes } from 'pg';
import {
  ColumnKind,
  ColumnLimit,
  DbKind,
  mysqlColumnKind,
  mysqlColumnLimit,
  postgresColumnKind,
  postgresOverLimitCondition,
  quoteIdent,
  TableInfo,
  TablePlan,
  TableReference,
} from './db-transfer-core';

// 이전·검증 스크립트의 DB 연결과 SQL. 로컬 DB(127.0.0.1·localhost)에만 붙는다(#81: 운영 DB에는 스크립트를 돌리지 않는다.
// 운영 데이터는 덤프 파일로 로컬에 옮겨 와서 돌린다).
// 계정은 저장소에 두지 않는다: MySQL은 ~/.my.cnf [client], PostgreSQL은 OS 사용자 이름 + ~/.pgpass(README "로컬 DB").

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

export type ConnectionTarget = {
  host: string;
  port: number;
  database: string;
};

function assertLocal(kind: DbKind, target: ConnectionTarget): void {
  if (!LOCAL_HOSTS.has(target.host)) {
    throw new Error(
      `${kind} 호스트(${target.host})가 로컬이 아닙니다. 이전·검증 스크립트는 127.0.0.1·localhost에서만 돈다`,
    );
  }
  if (!/^[A-Za-z0-9_]+$/.test(target.database)) {
    throw new Error(
      `${kind} DB 이름은 영문·숫자·_만 씁니다: '${target.database}'`,
    );
  }
}

/** ~/.my.cnf [client]의 user·password. 값은 출력하지 않는다. */
function readMyCnfClient(): { user?: string; password?: string } {
  let text: string;
  try {
    text = readFileSync(join(homedir(), '.my.cnf'), 'utf8');
  } catch {
    return {};
  }
  const result: { user?: string; password?: string } = {};
  let inClient = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const section = line.match(/^\[(.+)\]$/);
    if (section) {
      inClient = section[1].trim() === 'client';
      continue;
    }
    if (!inClient) continue;
    const pair = line.match(/^([A-Za-z_-]+)\s*=\s*(.*)$/);
    if (!pair) continue;
    const value = pair[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    if (pair[1] === 'user') result.user = value;
    if (pair[1] === 'password') result.password = value;
  }
  return result;
}

export type Row = Record<string, unknown>;

/** 두 DB를 같은 방식으로 다루기 위한 얇은 연결 래퍼. */
export interface DbSide {
  readonly kind: DbKind;
  readonly database: string;
  query(sql: string, params?: unknown[]): Promise<Row[]>;
  /** n번째(1부터) 파라미터 자리 표시. */
  placeholder(n: number): string;
  listTables(): Promise<TableInfo[]>;
  listReferences(): Promise<TableReference[]>;
  countRows(table: string): Promise<number>;
  /** 행을 batchSize씩 읽는다. 단일 정수 기본 키면 keyset, 아니면 OFFSET. */
  readRows(plan: TablePlan, batchSize: number): AsyncGenerator<Row[]>;
  insertRows(
    table: string,
    columns: string[],
    rows: unknown[][],
  ): Promise<void>;
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  /** 숫자 컬럼 합계(DB 안에서 계산). 실수는 double로 더한다. 행이 없으면 null. */
  sumColumn(
    table: string,
    column: string,
    kind: ColumnKind,
  ): Promise<string | null>;
  /** 날짜 값 SQL 식(따옴표 친 컬럼, MIN(…) 등)을 DB 안에서 같은 형식 문자열로 바꾸는 SQL 식. */
  formatDateExpr(expr: string, kind: 'date' | 'datetime'): string;
  close(): Promise<void>;
}

abstract class BaseSide {
  abstract readonly kind: DbKind;
  abstract query(sql: string, params?: unknown[]): Promise<Row[]>;
  abstract placeholder(n: number): string;

  protected q(name: string): string {
    return quoteIdent(this.kind, name);
  }

  /** 읽기 SELECT 목록. MySQL FLOAT는 CAST(… AS DOUBLE)로 저장된 float32 값을 그대로 읽는다(표시 자릿수로 잘리지 않게). */
  protected selectList(plan: TablePlan): string {
    return plan.columns
      .map((c) => {
        const ident = this.q(c.name);
        // float 짝은 두 DB 모두 4바이트 실수일 때만 나온다(pairKind).
        if (this.kind === 'mysql' && c.kind === 'float') {
          return `CAST(${ident} AS DOUBLE) AS ${ident}`;
        }
        return ident;
      })
      .join(', ');
  }

  async countRows(table: string): Promise<number> {
    const rows = await this.query(`SELECT COUNT(*) AS n FROM ${this.q(table)}`);
    return Number(rows[0].n);
  }

  async *readRows(plan: TablePlan, batchSize: number): AsyncGenerator<Row[]> {
    const select = this.selectList(plan);
    const pk = plan.primaryKey;
    const pkColumn = plan.columns.find((c) => c.name === pk[0]);
    const order = pk.map((c) => this.q(c)).join(', ');
    const table = this.q(plan.name);

    if (pk.length === 1 && pkColumn?.kind === 'integer') {
      let last: unknown = null;
      for (;;) {
        const where =
          last === null
            ? ''
            : `WHERE ${this.q(pk[0])} > ${this.placeholder(1)}`;
        const rows = await this.query(
          `SELECT ${select} FROM ${table} ${where} ORDER BY ${order} LIMIT ${batchSize}`,
          last === null ? [] : [last],
        );
        if (rows.length === 0) return;
        yield rows;
        last = rows[rows.length - 1][pk[0]];
        if (rows.length < batchSize) return;
      }
    }

    for (let offset = 0; ; offset += batchSize) {
      const rows = await this.query(
        `SELECT ${select} FROM ${table} ORDER BY ${order} LIMIT ${batchSize} OFFSET ${offset}`,
      );
      if (rows.length === 0) return;
      yield rows;
      if (rows.length < batchSize) return;
    }
  }

  async begin(): Promise<void> {
    await this.query(this.kind === 'mysql' ? 'START TRANSACTION' : 'BEGIN');
  }

  async commit(): Promise<void> {
    await this.query('COMMIT');
  }

  async rollback(): Promise<void> {
    await this.query('ROLLBACK');
  }
}

class MysqlSide extends BaseSide implements DbSide {
  readonly kind = 'mysql' as const;

  constructor(
    private readonly connection: mysql.Connection,
    readonly database: string,
  ) {
    super();
  }

  placeholder(): string {
    return '?';
  }

  async query(sql: string, params: unknown[] = []): Promise<Row[]> {
    const [rows] = await this.connection.query(sql, params);
    return Array.isArray(rows) ? (rows as Row[]) : [];
  }

  async listTables(): Promise<TableInfo[]> {
    const tables = await this.query(
      "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
    );
    const columns = await this.query(
      'SELECT TABLE_NAME AS t, COLUMN_NAME AS c, DATA_TYPE AS dt, COLUMN_TYPE AS ct, CHARACTER_MAXIMUM_LENGTH AS ml, CHARACTER_OCTET_LENGTH AS ol, IS_NULLABLE AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION',
    );
    const keys = await this.query(
      "SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'PRIMARY' ORDER BY TABLE_NAME, ORDINAL_POSITION",
    );
    return tables.map((t) => {
      const name = String(t.name);
      return {
        name,
        columns: columns
          .filter((c) => c.t === name)
          .map((c) => ({
            name: String(c.c),
            kind: mysqlColumnKind(String(c.dt)),
            nullable: c.n === 'YES',
            limit: mysqlColumnLimit({
              dataType: String(c.dt),
              columnType: String(c.ct),
              maxChars: c.ml as number | string | null,
              maxBytes: c.ol as number | string | null,
            }),
          })),
        primaryKey: keys.filter((k) => k.t === name).map((k) => String(k.c)),
      };
    });
  }

  async listReferences(): Promise<TableReference[]> {
    const rows = await this.query(
      'SELECT DISTINCT TABLE_NAME AS t, REFERENCED_TABLE_NAME AS r FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL',
    );
    return rows.map((r) => ({ table: String(r.t), refTable: String(r.r) }));
  }

  async insertRows(
    table: string,
    columns: string[],
    rows: unknown[][],
  ): Promise<void> {
    if (rows.length === 0) return;
    // mysql2 query()는 VALUES ?에 2차원 배열을 주면 여러 행 INSERT로 펼친다(값은 드라이버가 이스케이프).
    await this.connection.query(
      `INSERT INTO ${this.q(table)} (${columns.map((c) => this.q(c)).join(', ')}) VALUES ?`,
      [rows],
    );
  }

  async sumColumn(
    table: string,
    column: string,
    kind: ColumnKind,
  ): Promise<string | null> {
    const expr =
      kind === 'float' || kind === 'double'
        ? `CAST(${this.q(column)} AS DOUBLE)`
        : this.q(column);
    const rows = await this.query(
      `SELECT CAST(SUM(${expr}) AS CHAR) AS s FROM ${this.q(table)}`,
    );
    return rows[0].s === null ? null : String(rows[0].s);
  }

  formatDateExpr(expr: string, kind: 'date' | 'datetime'): string {
    return kind === 'date'
      ? `DATE_FORMAT(${expr}, '%Y-%m-%d')`
      : `DATE_FORMAT(${expr}, '%Y-%m-%d %H:%i:%s.%f')`;
  }

  async close(): Promise<void> {
    await this.connection.end();
  }
}

// pg 기본 파서는 date·timestamp를 JS Date(Node 시간대 적용)로, json을 객체로 바꾼다. 이전·검증은 원문 그대로 다룬다.
const PG_RAW_TEXT_OIDS = new Set([
  1082, // date
  1114, // timestamp
  1184, // timestamptz
  114, // json
  3802, // jsonb
  1700, // numeric
  20, // int8
]);

const pgRawTypes = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') => {
    if (PG_RAW_TEXT_OIDS.has(oid)) return (value: string) => value;
    return pgTypes.getTypeParser(oid, format as 'text');
  }) as typeof pgTypes.getTypeParser,
};

class PostgresSide extends BaseSide implements DbSide {
  readonly kind = 'postgres' as const;

  constructor(
    private readonly client: Client,
    readonly database: string,
  ) {
    super();
  }

  placeholder(n: number): string {
    return `$${n}`;
  }

  async query(sql: string, params: unknown[] = []): Promise<Row[]> {
    const result = await this.client.query(sql, params);
    return result.rows as Row[];
  }

  async listTables(): Promise<TableInfo[]> {
    const tables = await this.query(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY table_name",
    );
    const columns = await this.query(
      'SELECT table_name AS t, column_name AS c, data_type AS dt, udt_name AS udt, is_nullable AS n FROM information_schema.columns WHERE table_schema = current_schema() ORDER BY table_name, ordinal_position',
    );
    const keys = await this.query(
      `SELECT c.relname AS t, a.attname AS c
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indrelid
         JOIN pg_namespace ns ON ns.oid = c.relnamespace
         JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
        WHERE i.indisprimary AND ns.nspname = current_schema()
        ORDER BY c.relname, k.ord`,
    );
    return tables.map((t) => {
      const name = String(t.name);
      return {
        name,
        columns: columns
          .filter((c) => c.t === name)
          .map((c) => ({
            name: String(c.c),
            kind: postgresColumnKind(String(c.dt), String(c.udt)),
            nullable: c.n === 'YES',
          })),
        primaryKey: keys.filter((k) => k.t === name).map((k) => String(k.c)),
      };
    });
  }

  async listReferences(): Promise<TableReference[]> {
    const rows = await this.query(
      `SELECT DISTINCT src.relname AS t, ref.relname AS r
         FROM pg_constraint con
         JOIN pg_class src ON src.oid = con.conrelid
         JOIN pg_class ref ON ref.oid = con.confrelid
         JOIN pg_namespace ns ON ns.oid = con.connamespace
        WHERE con.contype = 'f' AND ns.nspname = current_schema()`,
    );
    return rows.map((r) => ({ table: String(r.t), refTable: String(r.r) }));
  }

  async insertRows(
    table: string,
    columns: string[],
    rows: unknown[][],
  ): Promise<void> {
    if (rows.length === 0) return;
    const params: unknown[] = [];
    const tuples = rows.map((row) => {
      const slots = row.map((value) => {
        params.push(value);
        return `$${params.length}`;
      });
      return `(${slots.join(', ')})`;
    });
    await this.query(
      `INSERT INTO ${this.q(table)} (${columns.map((c) => this.q(c)).join(', ')}) VALUES ${tuples.join(', ')}`,
      params,
    );
  }

  async sumColumn(
    table: string,
    column: string,
    kind: ColumnKind,
  ): Promise<string | null> {
    // real의 SUM은 real(4바이트)로 더해 정밀도를 잃는다. double precision으로 바꿔 더한다(MySQL SUM(float)도 double).
    const expr =
      kind === 'float' || kind === 'double'
        ? `${this.q(column)}::double precision`
        : `${this.q(column)}::numeric`;
    const rows = await this.query(
      `SELECT SUM(${expr})::text AS s FROM ${this.q(table)}`,
    );
    return rows[0].s === null ? null : String(rows[0].s);
  }

  formatDateExpr(expr: string, kind: 'date' | 'datetime'): string {
    return kind === 'date'
      ? `to_char(${expr}, 'YYYY-MM-DD')`
      : `to_char(${expr}, 'YYYY-MM-DD HH24:MI:SS.US')`;
  }

  /** MySQL 컬럼 한도를 넘는 행 수(역방향 이전 사전 점검). 값은 읽지 않는다. */
  async countOverLimit(
    table: string,
    column: string,
    limit: ColumnLimit,
  ): Promise<number> {
    const rows = await this.query(
      `SELECT COUNT(*) AS n FROM ${this.q(table)} WHERE ${postgresOverLimitCondition(this.q(column), limit)}`,
    );
    return Number(rows[0].n);
  }

  /** SERIAL 시퀀스를 각 테이블의 MAX(id)로 맞춘다(id를 그대로 옮기면 시퀀스는 1에 남는다). 맞춘 개수를 돌려준다. */
  async resetSequences(): Promise<
    Array<{ table: string; column: string; next: string }>
  > {
    const serials = await this.query(
      `SELECT table_name AS t, column_name AS c, pg_get_serial_sequence(quote_ident(table_name), column_name) AS s
         FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND pg_get_serial_sequence(quote_ident(table_name), column_name) IS NOT NULL
        ORDER BY table_name`,
    );
    const result: Array<{ table: string; column: string; next: string }> = [];
    for (const serial of serials) {
      const table = this.q(String(serial.t));
      const column = this.q(String(serial.c));
      // 행이 없으면 setval(seq, 1, false) → 다음 값 1. 있으면 setval(seq, max, true) → 다음 값 max+1.
      const rows = await this.query(
        `SELECT setval($1, COALESCE((SELECT MAX(${column}) FROM ${table}), 1), (SELECT MAX(${column}) FROM ${table}) IS NOT NULL)::text AS v,
                (SELECT MAX(${column}) FROM ${table}) IS NOT NULL AS has_rows`,
        [serial.s],
      );
      const value = BigInt(String(rows[0].v));
      result.push({
        table: String(serial.t),
        column: String(serial.c),
        next: String(rows[0].has_rows ? value + 1n : value),
      });
    }
    return result;
  }

  async close(): Promise<void> {
    await this.client.end();
  }
}

export async function openMysql(target: ConnectionTarget): Promise<MysqlSide> {
  assertLocal('mysql', target);
  const myCnf = readMyCnfClient();
  const connection = await mysql.createConnection({
    host: target.host,
    port: target.port,
    database: target.database,
    user: process.env.TRANSFER_MYSQL_USER ?? myCnf.user,
    password: process.env.TRANSFER_MYSQL_PASSWORD ?? myCnf.password ?? '',
    charset: 'utf8mb4',
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false,
    jsonStrings: true,
  });
  // datetime·date는 dateStrings로 문자열 그대로 읽으므로 세션 시간대의 영향을 받지 않는다.
  // 날짜 통합 테스트(#79)와 같이 UTC로 고정해 두어 NOW() 등 예외 경로도 운영(UTC)과 같게 한다.
  await connection.query("SET time_zone = '+00:00'");
  return new MysqlSide(connection, target.database);
}

export async function openPostgres(
  target: ConnectionTarget,
): Promise<PostgresSide> {
  assertLocal('postgres', target);
  const client = new Client({
    host: target.host,
    port: target.port,
    database: target.database,
    user: process.env.TRANSFER_PG_USER ?? userInfo().username,
    // 비우면 pg가 ~/.pgpass에서 찾는다.
    password: process.env.TRANSFER_PG_PASSWORD,
    types: pgRawTypes,
  });
  await client.connect();
  // 앱과 같은 세션 시간대(typeorm.config.ts, #80 결정 4). 날짜 출력 형식·실수 출력 자릿수도 고정한다.
  await client.query(
    "SET TimeZone = 'UTC'; SET DateStyle = 'ISO, YMD'; SET extra_float_digits = 1",
  );
  return new PostgresSide(client, target.database);
}

export type { MysqlSide, PostgresSide };

/** 이전·검증 CLI 공통 인자: --mysql-db, --pg-db, --mysql-port, --pg-port, --host. */
export function parseArgs(argv: string[]): Map<string, string> {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`알 수 없는 인자: ${arg}`);
    const eq = arg.indexOf('=');
    if (eq > 0) {
      args.set(arg.slice(2, eq), arg.slice(eq + 1));
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args.set(arg.slice(2), argv[i + 1]);
      i += 1;
    } else {
      args.set(arg.slice(2), 'true');
    }
  }
  return args;
}

export function requireArg(args: Map<string, string>, name: string): string {
  const value = args.get(name);
  if (!value) throw new Error(`--${name}이 필요합니다`);
  return value;
}

export function connectionTargets(args: Map<string, string>): {
  mysql: ConnectionTarget;
  postgres: ConnectionTarget;
} {
  const host = args.get('host') ?? '127.0.0.1';
  return {
    mysql: {
      host,
      port: Number(args.get('mysql-port') ?? 3306),
      database: requireArg(args, 'mysql-db'),
    },
    postgres: {
      host,
      port: Number(args.get('pg-port') ?? 5432),
      database: requireArg(args, 'pg-db'),
    },
  };
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}
