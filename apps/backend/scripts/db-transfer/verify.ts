import { writeFileSync } from 'fs';
import {
  canonicalRow,
  ColumnKind,
  failureMessage,
  planTables,
  quoteIdent,
  sumsEqual,
  TableHasher,
  TablePlan,
} from './db-transfer-core';
import {
  connectionTargets,
  DbSide,
  formatSeconds,
  openMysql,
  openPostgres,
  parseArgs,
  Row,
} from './db-transfer-db';

// 로컬 MySQL과 로컬 PostgreSQL의 데이터가 같은지 검증한다(#81). 이전 방향과 상관없이 두 DB를 비교한다.
//
//   make db-transfer-verify [TRANSFER_MYSQL_DB=…] [TRANSFER_PG_DB=…] [TRANSFER_REPORT=경로]
//
// 테이블마다:
// 1. 행 수
// 2. 숫자 컬럼 합계(DB 안에서 계산. 정수·decimal은 정확히, 실수는 double로 더해 상대 오차 1e-9)
// 3. 전체 행 비교: 두 DB의 모든 행을 기본 키 순서로 읽어 같은 문자열 형식으로 맞춘 뒤(db-transfer-core canonicalValue)
//    행마다 비교하고 테이블 해시(sha256)를 만든다. 다르면 컬럼 이름별 개수만 센다.
// 4. 날짜: 날짜 컬럼의 MIN·MAX와 기본 키 범위에 고르게 뽑은 표본 행을 DB 안에서 같은 형식 문자열로 바꿔 비교한다
//    (드라이버를 거치지 않은 값끼리 비교해, 양쪽 드라이버가 같은 방향으로 틀리는 경우도 잡는다).
// 5. PostgreSQL SERIAL 시퀀스가 MAX(id) 이상인지.
//
// 출력과 보고서(--report)에는 집계(행 수·합계·해시·개수)만 넣는다. 행 값과 날짜 값은 넣지 않는다(개인정보).

const READ_BATCH = 5000;
const DEFAULT_DATE_SAMPLES = 20;

type ColumnMismatch = Record<string, number>;

type TableReport = {
  table: string;
  rows: { mysql: number; postgres: number };
  sums: Array<{
    column: string;
    mysql: string | null;
    postgres: string | null;
    equal: boolean;
  }>;
  rowCompare: {
    mysqlSha256: string;
    postgresSha256: string;
    missingInPostgres: number;
    missingInMysql: number;
    mismatchedRows: number;
    mismatchedColumns: ColumnMismatch;
  };
  dates: {
    columns: number;
    minMaxEqual: boolean;
    samplesChecked: number;
    samplesMatched: number;
  };
  ok: boolean;
};

async function* flatten(batches: AsyncGenerator<Row[]>): AsyncGenerator<Row> {
  for await (const batch of batches) {
    for (const row of batch) yield row;
  }
}

function isIntegerKey(plan: TablePlan): boolean {
  return (
    plan.primaryKey.length === 1 &&
    plan.columns.find((c) => c.name === plan.primaryKey[0])?.kind === 'integer'
  );
}

/** 전체 행 비교. 정수 단일 키면 두 DB를 기본 키 순서로 함께 읽고(메모리 일정), 아니면(작은 코드 테이블) 모아서 비교한다. */
async function compareRows(
  plan: TablePlan,
  mysql: DbSide,
  pg: DbSide,
): Promise<TableReport['rowCompare']> {
  const hashMysql = new TableHasher();
  const hashPg = new TableHasher();
  const mismatchedColumns: ColumnMismatch = {};
  let missingInPostgres = 0;
  let missingInMysql = 0;
  let mismatchedRows = 0;

  const compareCanonical = (
    a: Array<string | null>,
    b: Array<string | null>,
  ): void => {
    let differs = false;
    plan.columns.forEach((column, i) => {
      if (a[i] !== b[i]) {
        mismatchedColumns[column.name] =
          (mismatchedColumns[column.name] ?? 0) + 1;
        differs = true;
      }
    });
    if (differs) mismatchedRows += 1;
  };

  if (isIntegerKey(plan)) {
    const key = plan.primaryKey[0];
    const a = flatten(mysql.readRows(plan, READ_BATCH));
    const b = flatten(pg.readRows(plan, READ_BATCH));
    let ra = await a.next();
    let rb = await b.next();
    while (!ra.done || !rb.done) {
      const order = ra.done
        ? 1
        : rb.done
          ? -1
          : compareBigInt(ra.value[key], rb.value[key]);
      if (order < 0) {
        missingInPostgres += 1;
        hashMysql.add(canonicalRow(ra.value, plan.columns));
        ra = await a.next();
      } else if (order > 0) {
        missingInMysql += 1;
        hashPg.add(canonicalRow(rb.value, plan.columns));
        rb = await b.next();
      } else {
        const ca = canonicalRow(ra.value, plan.columns);
        const cb = canonicalRow(rb.value, plan.columns);
        hashMysql.add(ca);
        hashPg.add(cb);
        compareCanonical(ca, cb);
        ra = await a.next();
        rb = await b.next();
      }
    }
  } else {
    const keyIndexes = plan.primaryKey.map((k) =>
      plan.columns.findIndex((c) => c.name === k),
    );
    const collect = async (
      side: DbSide,
    ): Promise<Map<string, Array<string | null>>> => {
      const map = new Map<string, Array<string | null>>();
      for await (const row of flatten(side.readRows(plan, READ_BATCH))) {
        const canonical = canonicalRow(row, plan.columns);
        map.set(JSON.stringify(keyIndexes.map((i) => canonical[i])), canonical);
      }
      return map;
    };
    const rowsMysql = await collect(mysql);
    const rowsPg = await collect(pg);
    for (const key of [
      ...new Set([...rowsMysql.keys(), ...rowsPg.keys()]),
    ].sort()) {
      const ca = rowsMysql.get(key);
      const cb = rowsPg.get(key);
      if (ca) hashMysql.add(ca);
      if (cb) hashPg.add(cb);
      if (!cb) missingInPostgres += 1;
      else if (!ca) missingInMysql += 1;
      else compareCanonical(ca, cb);
    }
  }

  return {
    mysqlSha256: hashMysql.digest().sha256,
    postgresSha256: hashPg.digest().sha256,
    missingInPostgres,
    missingInMysql,
    mismatchedRows,
    mismatchedColumns,
  };
}

function compareBigInt(a: unknown, b: unknown): number {
  const x = BigInt(String(a));
  const y = BigInt(String(b));
  return x < y ? -1 : x > y ? 1 : 0;
}

async function compareDates(
  plan: TablePlan,
  mysql: DbSide,
  pg: DbSide,
  samples: number,
): Promise<TableReport['dates']> {
  const dateColumns = plan.columns.filter(
    (c): c is TablePlan['columns'][number] & { kind: 'date' | 'datetime' } =>
      c.kind === 'date' || c.kind === 'datetime',
  );
  if (dateColumns.length === 0) {
    return {
      columns: 0,
      minMaxEqual: true,
      samplesChecked: 0,
      samplesMatched: 0,
    };
  }
  const minMaxEqual =
    (await minMaxNonNull(plan, dateColumns, mysql)) ===
    (await minMaxNonNull(plan, dateColumns, pg));

  if (!isIntegerKey(plan) || samples <= 0) {
    return {
      columns: dateColumns.length,
      minMaxEqual,
      samplesChecked: 0,
      samplesMatched: 0,
    };
  }
  const key = plan.primaryKey[0];
  const total = await mysql.countRows(plan.name);
  if (total === 0) {
    return {
      columns: dateColumns.length,
      minMaxEqual,
      samplesChecked: 0,
      samplesMatched: 0,
    };
  }
  const step = Math.max(1, Math.floor(total / samples));
  const ids: string[] = [];
  for (let offset = 0; offset < total && ids.length < samples; offset += step) {
    const rows = await mysql.query(
      `SELECT ${quoteIdent('mysql', key)} AS k FROM ${quoteIdent('mysql', plan.name)} ORDER BY ${quoteIdent('mysql', key)} LIMIT 1 OFFSET ${offset}`,
    );
    if (rows[0]) ids.push(String(rows[0].k));
  }

  const fetch = async (side: DbSide): Promise<Map<string, string>> => {
    const list = dateColumns
      .map(
        (c) =>
          `${side.formatDateExpr(quoteIdent(side.kind, c.name), c.kind)} AS ${quoteIdent(side.kind, c.name)}`,
      )
      .join(', ');
    const placeholders = ids.map((_, i) => side.placeholder(i + 1)).join(', ');
    const rows = await side.query(
      `SELECT ${quoteIdent(side.kind, key)} AS k, ${list} FROM ${quoteIdent(side.kind, plan.name)} WHERE ${quoteIdent(side.kind, key)} IN (${placeholders})`,
      ids,
    );
    return new Map(
      rows.map((r) => [
        String(r.k),
        JSON.stringify(dateColumns.map((c) => r[c.name] ?? null)),
      ]),
    );
  };
  const a = await fetch(mysql);
  const b = await fetch(pg);
  const matched = ids.filter(
    (id) => a.has(id) && a.get(id) === b.get(id),
  ).length;
  return {
    columns: dateColumns.length,
    minMaxEqual,
    samplesChecked: ids.length,
    samplesMatched: matched,
  };
}

async function minMaxNonNull(
  plan: TablePlan,
  columns: Array<{ name: string; kind: 'date' | 'datetime' }>,
  side: DbSide,
): Promise<string> {
  // 날짜 컬럼마다 MIN·MAX(NULL 제외)를 DB 안에서 서식화해 한 번에 읽는다.
  const list = columns
    .map((c, i) => {
      const ident = quoteIdent(side.kind, c.name);
      return `${side.formatDateExpr(`MIN(${ident})`, c.kind)} AS ${quoteIdent(side.kind, `min${i}`)}, ${side.formatDateExpr(`MAX(${ident})`, c.kind)} AS ${quoteIdent(side.kind, `max${i}`)}`;
    })
    .join(', ');
  const rows = await side.query(
    `SELECT ${list} FROM ${quoteIdent(side.kind, plan.name)}`,
  );
  return JSON.stringify(
    columns.flatMap((_, i) => [
      rows[0][`min${i}`] ?? null,
      rows[0][`max${i}`] ?? null,
    ]),
  );
}

async function compareSums(
  plan: TablePlan,
  mysql: DbSide,
  pg: DbSide,
): Promise<TableReport['sums']> {
  const numeric: ColumnKind[] = ['integer', 'decimal', 'float', 'double'];
  const result: TableReport['sums'] = [];
  for (const column of plan.columns.filter((c) => numeric.includes(c.kind))) {
    const a = await mysql.sumColumn(plan.name, column.name, column.kind);
    const b = await pg.sumColumn(plan.name, column.name, column.kind);
    result.push({
      column: column.name,
      mysql: a,
      postgres: b,
      equal: sumsEqual(a, b, column.kind),
    });
  }
  return result;
}

async function checkSequences(pg: DbSide): Promise<string[]> {
  const serials = await pg.query(
    `SELECT table_name AS t, column_name AS c, pg_get_serial_sequence(quote_ident(table_name), column_name) AS s
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND pg_get_serial_sequence(quote_ident(table_name), column_name) IS NOT NULL`,
  );
  const problems: string[] = [];
  for (const serial of serials) {
    const table = quoteIdent('postgres', String(serial.t));
    const column = quoteIdent('postgres', String(serial.c));
    // 시퀀스 이름은 pg_get_serial_sequence가 따옴표까지 붙여 준 regclass 문자열이다.
    const rows = await pg.query(
      `SELECT (SELECT MAX(${column}) FROM ${table})::text AS max_id, last_value::text AS last_value, is_called FROM ${String(serial.s)}`,
    );
    const {
      max_id: maxId,
      last_value: lastValue,
      is_called: isCalled,
    } = rows[0] as {
      max_id: string | null;
      last_value: string;
      is_called: boolean;
    };
    if (maxId !== null && !(isCalled && BigInt(lastValue) >= BigInt(maxId))) {
      problems.push(`${serial.t}.${serial.c}`);
    }
  }
  return problems;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const targets = connectionTargets(args);
  const samples = Number(args.get('date-samples') ?? DEFAULT_DATE_SAMPLES);
  const reportPath = args.get('report');
  const only = args.get('table');

  const started = Date.now();
  const mysql = await openMysql(targets.mysql);
  const pg = await openPostgres(targets.postgres);
  try {
    console.log(`검증: MySQL ${mysql.database} ↔ PostgreSQL ${pg.database}`);
    const plans = planTables(
      { kind: 'mysql', tables: await mysql.listTables() },
      { kind: 'postgres', tables: await pg.listTables() },
    ).filter((p) => !only || p.name === only);

    const reports: TableReport[] = [];
    for (const plan of plans) {
      const tableStarted = Date.now();
      const rows = {
        mysql: await mysql.countRows(plan.name),
        postgres: await pg.countRows(plan.name),
      };
      const sums = await compareSums(plan, mysql, pg);
      const rowCompare = await compareRows(plan, mysql, pg);
      const dates = await compareDates(plan, mysql, pg, samples);
      const ok =
        rows.mysql === rows.postgres &&
        sums.every((s) => s.equal) &&
        rowCompare.mysqlSha256 === rowCompare.postgresSha256 &&
        rowCompare.mismatchedRows === 0 &&
        rowCompare.missingInMysql === 0 &&
        rowCompare.missingInPostgres === 0 &&
        dates.minMaxEqual &&
        dates.samplesMatched === dates.samplesChecked;
      reports.push({ table: plan.name, rows, sums, rowCompare, dates, ok });

      const mismatchNote = Object.keys(rowCompare.mismatchedColumns).length
        ? ` 다른 컬럼: ${Object.entries(rowCompare.mismatchedColumns)
            .map(([c, n]) => `${c}(${n})`)
            .join(', ')}`
        : '';
      console.log(
        `  ${ok ? 'OK ' : 'NG '} ${plan.name}: 행 ${rows.mysql}/${rows.postgres}, 합계 ${sums.filter((s) => s.equal).length}/${sums.length}, ` +
          `행 해시 ${rowCompare.mysqlSha256 === rowCompare.postgresSha256 ? '같음' : '다름'}` +
          (rowCompare.missingInPostgres || rowCompare.missingInMysql
            ? `(PG 없음 ${rowCompare.missingInPostgres}, MySQL 없음 ${rowCompare.missingInMysql})`
            : '') +
          `, 날짜 ${dates.columns}컬럼 MIN·MAX ${dates.minMaxEqual ? '같음' : '다름'} 표본 ${dates.samplesMatched}/${dates.samplesChecked}` +
          ` (${formatSeconds(Date.now() - tableStarted)})${mismatchNote}`,
      );
    }

    const sequenceProblems = await checkSequences(pg);
    console.log(
      sequenceProblems.length === 0
        ? '  OK  PostgreSQL 시퀀스: 모두 MAX(id) 이상'
        : `  NG  PostgreSQL 시퀀스가 MAX(id)보다 작음: ${sequenceProblems.join(', ')}`,
    );

    const failed = reports.filter((r) => !r.ok).map((r) => r.table);
    const summary = {
      mysqlDatabase: mysql.database,
      postgresDatabase: pg.database,
      tables: reports.length,
      totalRows: reports.reduce((n, r) => n + r.rows.mysql, 0),
      failedTables: failed,
      sequenceProblems,
      seconds: Math.round((Date.now() - started) / 100) / 10,
      reports,
    };
    if (reportPath) {
      writeFileSync(reportPath, `${JSON.stringify(summary, null, 2)}\n`);
      console.log(`보고서: ${reportPath}`);
    }
    if (failed.length > 0 || sequenceProblems.length > 0) {
      throw new Error(
        `불일치: 테이블 ${failed.join(', ') || '없음'}, 시퀀스 ${sequenceProblems.join(', ') || '없음'}`,
      );
    }
    console.log(
      `검증 통과: 테이블 ${reports.length}개, ${summary.totalRows}행, 총 ${formatSeconds(Date.now() - started)}`,
    );
  } finally {
    await mysql.close();
    await pg.close();
  }
}

main().catch((error: Error) => {
  console.error(`검증 실패: ${failureMessage(error)}`);
  process.exit(1);
});
