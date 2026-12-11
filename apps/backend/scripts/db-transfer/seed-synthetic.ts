import {
  failureMessage,
  orderTablesByReferences,
  quoteIdent,
} from './db-transfer-core';
import {
  formatSeconds,
  openMysql,
  openPostgres,
  parseArgs,
  requireArg,
} from './db-transfer-db';

// 이전·검증 스크립트를 운영 덤프 없이 시험하기 위한 합성 데이터 생성기(#81). 로컬 MySQL 이슈 DB(melo_dev_<번호>)에만 쓴다.
//
//   npx ts-node scripts/db-transfer/seed-synthetic.ts --mysql-db melo_dev_81 [--pg-db melo_dev_81] [--rows 200]
//
// - 마이그레이션이 만든 MySQL 스키마(information_schema)를 읽어 모든 테이블에 --rows행씩 넣는다(외래 키 순서).
// - 값은 경계값을 돌려 쓴다: NULL, 한글·이모지·따옴표·역슬래시·줄바꿈·앞뒤 공백·대소문자, 음수·끝자리 0 decimal,
//   float32로 정확히 표현되지 않는 값(0.1, 123456.7, 16777217), JSON 여러 형태, datetime 소수 초,
//   미국 DST 경계 시각(시간대 변환이 끼면 바뀌는 값), 아주 이른·늦은 날짜.
// - --pg-db를 주면 PostgreSQL baseline에서 boolean인 MySQL tinyint 컬럼(menstrual_cycle.is_end 등)에 0·1만 넣는다.
// - 기본 키가 문자열인 코드 테이블(authority·sign_with)은 시드 행만 쓰고 늘리지 않는다.
// - 옮기지 않는 테이블(migrations, profile_inquiry)도 채워서, 이전이 그 행을 건너뛰는지 본다.

const STRINGS = [
  '한글 메뉴',
  '😀 이모지🍜',
  '따옴표 \' " 섞임',
  '역슬래시 \\ 경로',
  '줄\n바꿈\t탭',
  '  앞뒤 공백  ',
  'MiXeD Case',
  '',
];
const FLOATS = [0.1, 3.14159, 123456.7, -2.5, 1e-7, 16777217, 0.30000001, 0];
const JSONS = [
  '{"a": 1, "b": [1, 2.5, "한글"], "c": null}',
  '[]',
  '{"z": {"y": true}, "emoji": "😀", "quote": "\\"q\\""}',
  '{"num": 1.0, "big": 12345678901234, "neg": -0.5}',
  '{"carbohydrate": 50, "protein": 30, "fat": 20}',
  '["아침", "점심", 3]',
];
const DATETIMES = [
  '2026-03-08 02:30:00', // 미국 DST 시작으로 존재하지 않는 시각
  '2026-11-01 01:30:00', // 미국 DST 끝으로 두 번 있는 시각
  '2026-03-17 00:00:00',
  '2026-12-31 23:59:59',
  '1970-01-01 00:00:00',
  '2038-01-19 03:14:08', // 32비트 time_t 경계 다음
  '1000-01-01 00:00:00',
  '9999-12-31 23:59:59',
];
const FRACTIONS = ['.123456', '.000001', '.500000', '.999999', ''];

type MysqlColumn = {
  name: string;
  dataType: string;
  columnType: string;
  nullable: boolean;
  autoIncrement: boolean;
  maxLength: number | null;
  precision: number | null;
  scale: number | null;
  datetimePrecision: number | null;
};

function stringValue(i: number, maxLength: number | null): string {
  const base = `${i.toString(36)}_${STRINGS[i % STRINGS.length]}`;
  return maxLength ? [...base].slice(0, maxLength).join('') : base;
}

function decimalValue(i: number, precision: number, scale: number): string {
  const intDigits = Math.max(1, precision - scale);
  const intPart = (i * 7919) % 10 ** Math.min(intDigits, 9);
  const fracPart =
    scale > 0 ? String((i * 37) % 10 ** scale).padStart(scale, '0') : '';
  const sign = i % 5 === 1 ? '-' : '';
  return scale > 0 ? `${sign}${intPart}.${fracPart}` : `${sign}${intPart}`;
}

function integerValue(
  column: MysqlColumn,
  i: number,
  booleanLike: boolean,
): number | string {
  if (booleanLike) return i % 2;
  const unsigned = column.columnType.includes('unsigned');
  switch (column.dataType) {
    case 'tinyint':
      return unsigned ? (i * 37) % 256 : ((i * 37) % 256) - 128;
    case 'smallint':
      return unsigned ? (i * 997) % 65536 : ((i * 997) % 65536) - 32768;
    case 'bigint':
      return i % 3 === 0 ? String(9007199254740993n + BigInt(i)) : i * 104729;
    default:
      return i % 4 === 1 ? -(i * 7919) : i * 7919;
  }
}

function dateValue(i: number): string {
  const d = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000);
  return i % 9 === 4 ? '1970-01-01' : d.toISOString().slice(0, 10);
}

function dateTimeValue(i: number, precision: number): string {
  const base = DATETIMES[i % DATETIMES.length];
  if (precision <= 0) return base;
  return `${base}${FRACTIONS[i % FRACTIONS.length].slice(0, precision + 1)}`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const database = requireArg(args, 'mysql-db');
  if (!/^melo_dev_[1-9][0-9]*$/.test(database)) {
    throw new Error(
      `합성 데이터는 이슈 DB(melo_dev_<번호>, 0 제외)에만 넣습니다: ${database}`,
    );
  }
  const rowsPerTable = Number(args.get('rows') ?? 200);
  const mysql = await openMysql({
    host: args.get('host') ?? '127.0.0.1',
    port: Number(args.get('mysql-port') ?? 3306),
    database,
  });

  const booleanColumns = new Set<string>();
  if (args.get('pg-db')) {
    const pg = await openPostgres({
      host: args.get('host') ?? '127.0.0.1',
      port: Number(args.get('pg-port') ?? 5432),
      database: args.get('pg-db'),
    });
    try {
      const rows = await pg.query(
        "SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND data_type = 'boolean'",
      );
      rows.forEach((r) => booleanColumns.add(`${r.t}.${r.c}`));
    } finally {
      await pg.close();
    }
  }

  const started = Date.now();
  try {
    const columns = await mysql.query(
      `SELECT TABLE_NAME AS t, COLUMN_NAME AS c, DATA_TYPE AS dt, COLUMN_TYPE AS ct, IS_NULLABLE AS n, EXTRA AS extra,
              CHARACTER_MAXIMUM_LENGTH AS len, NUMERIC_PRECISION AS p, NUMERIC_SCALE AS s, DATETIME_PRECISION AS dp
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    );
    const fks = await mysql.query(
      `SELECT TABLE_NAME AS t, COLUMN_NAME AS c, REFERENCED_TABLE_NAME AS rt, REFERENCED_COLUMN_NAME AS rc
         FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL`,
    );
    const tables = [...new Set(columns.map((c) => String(c.t)))];
    const order = orderTablesByReferences(
      tables,
      fks.map((f) => ({ table: String(f.t), refTable: String(f.rt) })),
    );
    const fkOf = new Map(
      fks.map((f) => [
        `${f.t}.${f.c}`,
        { table: String(f.rt), column: String(f.rc) },
      ]),
    );
    // 이번 실행에서 새로 넣은 부모 행의 키. 기존 행(테스트 데이터)과 겹쳐 UNIQUE에 걸리지 않게 새 키만 쓴다.
    const newKeys = new Map<string, unknown[]>();

    for (const table of order) {
      const tableColumns: MysqlColumn[] = columns
        .filter((c) => c.t === table)
        .map((c) => ({
          name: String(c.c),
          dataType: String(c.dt),
          columnType: String(c.ct),
          nullable: c.n === 'YES',
          autoIncrement: String(c.extra).includes('auto_increment'),
          maxLength: c.len === null ? null : Number(c.len),
          precision: c.p === null ? null : Number(c.p),
          scale: c.s === null ? null : Number(c.s),
          datetimePrecision: c.dp === null ? null : Number(c.dp),
        }));
      const pk = await mysql.query(
        "SELECT COLUMN_NAME AS c FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY'",
        [table],
      );
      const pkColumn = pk.length === 1 ? String(pk[0].c) : null;
      const pkIsAuto = tableColumns.find(
        (c) => c.name === pkColumn,
      )?.autoIncrement;
      if (!pkIsAuto) {
        // 문자열 기본 키(코드 테이블)는 기존 값을 부모 키로 쓴다.
        const existing = pkColumn
          ? await mysql.query(
              `SELECT ${quoteIdent('mysql', pkColumn)} AS k FROM ${quoteIdent('mysql', table)}`,
            )
          : [];
        newKeys.set(
          `${table}.${pkColumn}`,
          existing.map((r) => r.k),
        );
        continue;
      }

      const insertColumns = tableColumns.filter((c) => !c.autoIncrement);
      const pending: unknown[][] = [];
      const flush = async (): Promise<void> => {
        await mysql.insertRows(
          table,
          insertColumns.map((c) => c.name),
          pending.splice(0),
        );
      };
      // 값 번호는 기존 행 수 다음부터 쓴다(여러 번 실행해도 UNIQUE 문자열이 겹치지 않게).
      const base = await mysql.countRows(table);
      for (let n = 1; n <= rowsPerTable; n += 1) {
        const i = base + n;
        const values = insertColumns.map((column) => {
          const fk = fkOf.get(`${table}.${column.name}`);
          if (fk) {
            const parents = newKeys.get(`${fk.table}.${fk.column}`) ?? [];
            if (column.nullable && i % 11 === 5) return null;
            if (parents.length === 0) {
              throw new Error(
                `${table}.${column.name}: 부모 ${fk.table}에 넣은 행이 없습니다`,
              );
            }
            // 하나의 부모에 하나의 자식(1:1·UNIQUE FK)이 되도록 i번째 부모를 쓴다. 부모가 적으면 돌려 쓴다.
            return parents[(n - 1) % parents.length];
          }
          if (column.nullable && i % 7 === 3) return null;
          switch (column.dataType) {
            case 'tinyint':
            case 'smallint':
            case 'mediumint':
            case 'int':
            case 'bigint':
              return integerValue(
                column,
                i,
                booleanColumns.has(`${table}.${column.name}`),
              );
            case 'decimal':
              return decimalValue(i, column.precision ?? 10, column.scale ?? 0);
            case 'float':
            case 'double':
              return FLOATS[i % FLOATS.length];
            case 'json':
              return JSONS[i % JSONS.length];
            case 'date':
              return dateValue(i);
            case 'datetime':
              return dateTimeValue(i, column.datetimePrecision ?? 0);
            default:
              return stringValue(i, column.maxLength);
          }
        });
        pending.push(values);
        if (pending.length >= 1000) await flush();
      }
      await flush();
      // AUTO_INCREMENT 기본 키: 방금 넣은 행은 가장 큰 rowsPerTable개다(이 연결만 쓰는 로컬 DB).
      const rows = await mysql.query(
        `SELECT ${quoteIdent('mysql', pkColumn)} AS k FROM ${quoteIdent('mysql', table)} ORDER BY ${quoteIdent('mysql', pkColumn)} DESC LIMIT ${rowsPerTable}`,
      );
      newKeys.set(`${table}.${pkColumn}`, rows.map((r) => r.k).reverse());
      console.log(`  ${table}: ${rowsPerTable}행`);
    }
    console.log(
      `합성 데이터 완료: 테이블 ${order.length}개, ${formatSeconds(Date.now() - started)}`,
    );
  } finally {
    await mysql.close();
  }
}

main().catch((error: Error) => {
  console.error(`합성 데이터 실패: ${failureMessage(error)}`);
  process.exit(1);
});
