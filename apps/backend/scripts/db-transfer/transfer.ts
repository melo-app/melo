import {
  convertValue,
  DbKind,
  describeDbError,
  describeLimit,
  failureMessage,
  insertBatchSize,
  orderTablesByReferences,
  planTables,
  TablePlan,
  TransferValueError,
} from './db-transfer-core';
import {
  connectionTargets,
  DbSide,
  formatSeconds,
  openMysql,
  openPostgres,
  parseArgs,
  PostgresSide,
} from './db-transfer-db';

// 로컬 MySQL ↔ 로컬 PostgreSQL 행 이전(#81). 스키마는 만들지 않는다: 대상 DB에 마이그레이션을 먼저 적용해 둔다
// (PostgreSQL은 baseline, 역방향 MySQL은 원본 MySQL의 스키마 덤프). 절차는 docs/postgres-cutover.md.
//
//   make db-transfer FROM=mysql [TRANSFER_MYSQL_DB=…] [TRANSFER_PG_DB=…]
//   (직접) npx ts-node scripts/db-transfer/transfer.ts --from mysql --mysql-db melo_dev_81 --pg-db melo_dev_81
//
// - 대상 테이블이 모두 비어 있어야 시작한다(덮어쓰지 않는다).
// - MySQL로 되옮길 때는 MySQL 컬럼 한도를 넘는 값이 있는지 먼저 세고, 있으면 멈춘다(checkMysqlLimits).
// - 대상 DB의 외래 키로 적재 순서를 정하고, 전체를 트랜잭션 하나로 넣는다(실패하면 대상은 빈 상태로 돌아간다).
// - PostgreSQL로 옮기면 SERIAL 시퀀스를 MAX(id)로 맞춘다. MySQL AUTO_INCREMENT는 id를 넣으면 InnoDB가 스스로 올린다.
// - 출력은 테이블 이름·행 수·걸린 시간뿐이다(행 값은 출력하지 않는다. 운영 덤프에는 개인정보가 있다).

const READ_BATCH = 5000;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const from = args.get('from') as DbKind;
  if (from !== 'mysql' && from !== 'postgres') {
    throw new Error('--from mysql|postgres가 필요합니다');
  }
  const to: DbKind = from === 'mysql' ? 'postgres' : 'mysql';
  const targets = connectionTargets(args);

  const started = Date.now();
  const mysqlSide = await openMysql(targets.mysql);
  const pgSide = await openPostgres(targets.postgres);
  const source: DbSide = from === 'mysql' ? mysqlSide : pgSide;
  const target: DbSide = from === 'mysql' ? pgSide : mysqlSide;

  try {
    console.log(
      `이전: ${from} ${source.database} → ${to} ${target.database} (${targets.mysql.host}, MySQL :${targets.mysql.port}, PostgreSQL :${targets.postgres.port})`,
    );
    const plans = planTables(
      { kind: from, tables: await source.listTables() },
      { kind: to, tables: await target.listTables() },
    );
    const order = orderTablesByReferences(
      plans.map((p) => p.name),
      await target.listReferences(),
    );
    const planByName = new Map(plans.map((p) => [p.name, p]));

    const nonEmpty: string[] = [];
    for (const name of order) {
      const n = await target.countRows(name);
      if (n > 0) nonEmpty.push(`${name}(${n})`);
    }
    if (nonEmpty.length > 0) {
      throw new Error(
        `대상 ${to} ${target.database}에 이미 행이 있어 멈춥니다(새 DB에 스키마만 적용한 뒤 실행): ${nonEmpty.join(', ')}`,
      );
    }

    if (to === 'mysql') {
      await checkMysqlLimits(source as PostgresSide, order, planByName);
    }

    console.log(`테이블 ${order.length}개, 외래 키 순서: ${order.join(' → ')}`);
    await target.begin();
    let total = 0;
    try {
      for (const name of order) {
        const plan = planByName.get(name);
        const columns = plan.columns.map((c) => c.name);
        const batch = insertBatchSize(columns.length);
        const tableStarted = Date.now();
        let count = 0;
        for await (const rows of source.readRows(plan, READ_BATCH)) {
          const converted = rows.map((row) =>
            plan.columns.map((column) => {
              try {
                return convertValue(row[column.name], column, to);
              } catch (error) {
                if (error instanceof TransferValueError) {
                  throw new Error(`${name}.${column.name}: ${error.message}`);
                }
                throw error;
              }
            }),
          );
          for (let i = 0; i < converted.length; i += batch) {
            try {
              await target.insertRows(
                name,
                columns,
                converted.slice(i, i + batch),
              );
            } catch (error) {
              throw new Error(`${name} 적재 실패: ${describeDbError(error)}`);
            }
          }
          count += rows.length;
        }
        total += count;
        console.log(
          `  ${name}: ${count}행 (${formatSeconds(Date.now() - tableStarted)})`,
        );
      }

      if (to === 'postgres') {
        const sequences = await (target as PostgresSide).resetSequences();
        console.log(`시퀀스 ${sequences.length}개를 MAX(id) 다음 값으로 맞춤`);
      }
      await target.commit();
    } catch (error) {
      await target.rollback();
      throw error;
    }

    // 커밋 뒤 두 DB의 행 수를 다시 센다(값 비교는 verify.ts).
    const mismatched: string[] = [];
    for (const name of order) {
      const [a, b] = [
        await source.countRows(name),
        await target.countRows(name),
      ];
      if (a !== b) mismatched.push(`${name}(${a} ↔ ${b})`);
    }
    if (mismatched.length > 0) {
      throw new Error(`이전 뒤 행 수가 다릅니다: ${mismatched.join(', ')}`);
    }
    console.log(
      `완료: ${total}행, 테이블 ${order.length}개 행 수 일치, 총 ${formatSeconds(Date.now() - started)}`,
    );
  } finally {
    await mysqlSide.close();
    await pgSide.close();
  }
}

/**
 * 역방향(PostgreSQL → MySQL) 사전 점검: PostgreSQL을 쓰는 동안 들어온 값 중 MySQL 컬럼 한도(varchar 글자 수,
 * text 바이트 수, 정수 범위)를 넘는 것을 적재 전에 모두 센다. 하나라도 있으면 아무것도 넣지 않고 멈춘다.
 * 출력은 테이블·컬럼·행 수·한도뿐이다. MySQL `utf8mb4_0900_ai_ci` UNIQUE 충돌(악센트만 다른 값 등)은 여기서 찾지 않고
 * 적재 중 ER_DUP_ENTRY로 멈춘다(트랜잭션 하나라 대상은 빈 상태로 돌아간다. 처리는 docs/postgres-cutover.md 되돌리기 B).
 */
async function checkMysqlLimits(
  source: PostgresSide,
  order: string[],
  planByName: Map<string, TablePlan>,
): Promise<void> {
  const problems: string[] = [];
  let checked = 0;
  for (const name of order) {
    for (const column of planByName.get(name).columns) {
      // boolean 짝(tinyint ↔ boolean)은 변환에서 0·1만 나온다.
      if (!column.targetLimit || column.kind === 'boolean') continue;
      checked += 1;
      const n = await source.countOverLimit(
        name,
        column.name,
        column.targetLimit,
      );
      if (n > 0) {
        problems.push(
          `${name}.${column.name}: ${n}행이 MySQL 한도(${describeLimit(column.targetLimit)})를 넘음`,
        );
      }
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `MySQL에 넣을 수 없는 값이 있어 멈춥니다(아무것도 넣지 않음):\n- ${problems.join('\n- ')}`,
    );
  }
  console.log(`MySQL 컬럼 한도 사전 점검: 컬럼 ${checked}개 통과`);
}

main().catch((error: Error) => {
  console.error(`이전 실패: ${failureMessage(error)}`);
  process.exit(1);
});
