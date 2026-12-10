// 반드시 첫 import: 엔티티를 불러오기 전에 DB_TYPE을 테스트 값으로 고정한다.
import './pin-db-type';
import { readdirSync } from 'fs';
import { join } from 'path';
import * as mysql2 from 'mysql2/promise';
import { Client } from 'pg';
import { DataSource, MigrationInterface } from 'typeorm';
import { migrationsDirName } from '../../src/config/db-type';
import {
  buildDbTestDataSourceOptions,
  DbTestConnection,
  resolveDbTestConnection,
} from './db-test-config';
import { sql } from './db-test-sql';

// 날짜 통합 테스트 전체 실행 전 한 번: 대상 DB를 지우고 다시 만든 뒤 마이그레이션을 적용하고 시드를 넣는다.
// 스키마는 운영과 같이 마이그레이션으로만 만든다(synchronize 안 씀). 그래서 마이그레이션이 만든 컬럼 타입·기본값 그대로 검사한다.
// MySQL은 src/migrations 45개, PostgreSQL은 src/migrations-postgres(baseline)를 적용한다.

// 빈 DB에서는 실패하는 MySQL 데이터 전용 마이그레이션. 운영 식당 카탈로그(restaurant:import로 넣은 데이터)가 있다고 보고
// 대상 행 수를 확인한 뒤 고치므로 빈 DB에서는 오류를 던진다. 스키마(DDL)를 바꾸지 않으므로 건너뛰어도 테이블 구조는 운영과 같다.
// 새 마이그레이션이 같은 이유로 실패하면 DDL이 없는지 확인하고 여기에 이름을 더한다.
const SKIPPED_DATA_MIGRATIONS = new Set([
  'NormalizeRestaurantMenuUnitQuantities1783100000000',
  'AddOfficialRestaurantMenuAdditions1783400000000',
]);

async function loadMigrations(
  connection: DbTestConnection,
): Promise<Array<new () => MigrationInterface>> {
  const directory = join(
    __dirname,
    `../../src/${migrationsDirName(connection.type)}`,
  );
  const classes: Array<new () => MigrationInterface> = [];
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith('.ts')) continue;
    const exported = (await import(join(directory, file))) as Record<
      string,
      unknown
    >;
    for (const value of Object.values(exported)) {
      if (
        typeof value === 'function' &&
        !SKIPPED_DATA_MIGRATIONS.has(value.name)
      ) {
        classes.push(value as new () => MigrationInterface);
      }
    }
  }
  if (classes.length === 0) {
    throw new Error(`마이그레이션을 찾지 못했습니다: ${directory}`);
  }
  return classes;
}

// 이름은 resolveDbTestConnection이 melo_dev_<번호>로 검사했다. make db-create와 같은 설정으로 만든다.
async function recreateDatabase(connection: DbTestConnection): Promise<void> {
  if (connection.type === 'postgres') {
    const admin = new Client({
      host: connection.host,
      port: connection.port,
      user: connection.username,
      password: connection.password,
      database: 'postgres',
    });
    await admin.connect();
    try {
      // 개발 서버(make backend-dev)·psql 연결이 남아 있으면 PostgreSQL DROP은 실패한다(MySQL은 지운다).
      // 이 이슈 DB의 연결을 끊고 지운다(PG 13+). 이름은 melo_dev_<번호>로 검사했다.
      await admin.query(
        `DROP DATABASE IF EXISTS "${connection.database}" WITH (FORCE)`,
      );
      await admin.query(
        `CREATE DATABASE "${connection.database}" ENCODING 'UTF8' TEMPLATE template0`,
      );
    } finally {
      await admin.end();
    }
    return;
  }

  const admin = await mysql2.createConnection({
    host: connection.host,
    port: connection.port,
    user: connection.username,
    password: connection.password,
  });
  try {
    await admin.query(`DROP DATABASE IF EXISTS \`${connection.database}\``);
    await admin.query(
      `CREATE DATABASE \`${connection.database}\` CHARACTER SET utf8mb4`,
    );
  } finally {
    await admin.end();
  }
}

export default async function globalSetup(): Promise<void> {
  if (new Date().getTimezoneOffset() !== 0) {
    throw new Error(
      'Node 시간대가 UTC가 아닙니다. TZ=UTC로 실행하세요(make backend-db-test가 넘긴다)',
    );
  }

  const connection = resolveDbTestConnection();
  await recreateDatabase(connection);

  const dataSource = new DataSource({
    ...buildDbTestDataSourceOptions(connection),
    migrations: await loadMigrations(connection),
  });
  await dataSource.initialize();
  try {
    await dataSource.runMigrations({ transaction: 'each' });
    // authority·sign_with 시드는 마이그레이션에 없다(apps/backend/CLAUDE.md "데이터·스키마 메모").
    await dataSource.query(
      sql(
        "INSERT INTO `authority` (`role`) VALUES ('USER'), ('TESTER'), ('ADMIN')",
      ),
    );
    await dataSource.query(
      sql(
        "INSERT INTO `sign_with` (`platform`) VALUES ('KAKAO'), ('APPLE'), ('LOCAL')",
      ),
    );
  } finally {
    await dataSource.destroy();
  }
}
