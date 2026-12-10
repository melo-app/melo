// 반드시 첫 import: 엔티티(db-column-types)를 불러오기 전에 DB_TYPE을 테스트 값으로 고정한다.
import { DB_TEST_TYPE } from './pin-db-type';
import { readFileSync } from 'fs';
import { homedir, userInfo } from 'os';
import { join } from 'path';
import { DataSourceOptions } from 'typeorm';
// TypeORM의 mysql 드라이버가 기본으로 불러오는 것과 같은 mysql2 패키지다.
import * as mysql2 from 'mysql2';
import { assertEntityDbType } from '../../src/config/db-column-types';
import {
  DbType,
  defaultDbPort,
  migrationsDirName,
  migrationsTableName,
} from '../../src/config/db-type';
import { MeloNamingStrategy } from '../../src/config/melo-naming-strategy';
import { PostgresIntegerRoundingSubscriber } from '../../src/config/postgres-integer-rounding.subscriber';

export { DB_TEST_TYPE };

// 실제 DB에 붙는 날짜 통합 테스트(#79, 두 DB는 #80)의 접속 설정.
//
// - DB 종류는 DB_TEST_TYPE(mysql|postgres, 기본 mysql). make backend-db-test DB_TYPE=postgres로 고른다.
// - 접속 정보는 앱의 DB_*·.env가 아니라 DB_TEST_*로만 받는다. 앱 설정을 실수로 읽어 운영 DB를 가리키지 않게 한다.
// - 테스트는 실행마다 대상 DB를 DROP/CREATE하므로, 호스트가 로컬이고 DB 이름이 이슈별 로컬 DB(melo_dev_<번호>)일 때만 돈다.
// - 시간대: Node는 TZ=UTC(운영 서버와 같음). DB 세션은 MySQL time_zone='+00:00'(RDS 기본값 UTC로 가정),
//   PostgreSQL TimeZone='UTC'(운영 설정 typeorm.config.ts와 같음)로 고정한다.
//   로컬 DB 서버가 KST여도 CURRENT_TIMESTAMP·NOW()가 운영과 같은 값이 되게 하려는 것이다(#79·#80 결정).

export const DB_TEST_SESSION_TIME_ZONE = '+00:00';
// src/config/typeorm.config.ts의 POSTGRES_SESSION_TIME_ZONE과 같다(그 파일은 .env를 읽어서 import하지 않는다).
export const DB_TEST_POSTGRES_TIME_ZONE = 'UTC';

const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost']);
const ALLOWED_DB_NAME = /^melo_dev_[0-9]+$/;

export type DbTestConnection = {
  type: DbType;
  host: string;
  port: number;
  username: string;
  // PostgreSQL은 비워 두면(undefined) pg가 ~/.pgpass에서 찾는다.
  password: string | undefined;
  database: string;
};

/** ~/.my.cnf의 [client] user·password(로컬 MySQL 계정, README "로컬 DB"). 값은 출력하지 않는다. */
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

/** 계정: DB_TEST_USERNAME·DB_TEST_PASSWORD. 없으면 MySQL은 ~/.my.cnf, PostgreSQL은 OS 사용자 이름 + ~/.pgpass. */
function resolveCredentials(type: DbType): {
  username: string | undefined;
  password: string | undefined;
} {
  if (process.env.DB_TEST_USERNAME !== undefined) {
    return {
      username: process.env.DB_TEST_USERNAME,
      password: process.env.DB_TEST_PASSWORD ?? '',
    };
  }
  if (type === 'postgres') {
    return {
      username: userInfo().username,
      password: process.env.DB_TEST_PASSWORD,
    };
  }
  const myCnf = readMyCnfClient();
  return {
    username: myCnf.user,
    password: process.env.DB_TEST_PASSWORD ?? myCnf.password ?? '',
  };
}

/** DB_TEST_* 환경변수로 접속 정보를 만들고 안전 조건을 검사한다. */
export function resolveDbTestConnection(): DbTestConnection {
  const type = DB_TEST_TYPE;
  const host = process.env.DB_TEST_HOST || '127.0.0.1';
  const port = Number(process.env.DB_TEST_PORT || defaultDbPort(type));
  const database = process.env.DB_TEST_NAME ?? '';

  if (!ALLOWED_HOSTS.has(host)) {
    throw new Error(
      `DB_TEST_HOST(${host})가 로컬이 아닙니다. 날짜 통합 테스트는 DB를 지우고 다시 만들므로 127.0.0.1·localhost에서만 돈다`,
    );
  }
  if (!ALLOWED_DB_NAME.test(database)) {
    throw new Error(
      `DB_TEST_NAME('${database}')이 melo_dev_<번호> 형식이 아닙니다. make backend-db-test로 실행하세요(이슈별 DB 이름을 넘긴다)`,
    );
  }
  // melo_dev_0은 메인 체크아웃(main) 개발 DB다. 지우면 안 되므로 CI(job 전용 컨테이너 DB)에서만 허용한다.
  if (database === 'melo_dev_0' && process.env.CI !== 'true') {
    throw new Error(
      'melo_dev_0은 메인 체크아웃 개발 DB라 날짜 통합 테스트가 지우지 않습니다. 이슈 브랜치에서 실행하세요',
    );
  }

  const { username, password } = resolveCredentials(type);
  if (!username) {
    throw new Error(
      'DB 계정이 없습니다. DB_TEST_USERNAME·DB_TEST_PASSWORD를 주거나 ~/.my.cnf [client]에 user·password를 둔다',
    );
  }

  return { type, host, port, username, password, database };
}

/**
 * TypeORM mysql 드라이버에 넘길 mysql2 대체 객체. 풀이 새 연결을 만들 때마다 세션 시간대를 먼저 고정한다.
 * mysql2 풀은 'connection' 이벤트를 연결을 돌려주기 전에 보내고, 같은 연결의 쿼리는 순서대로 돌므로
 * 이후 모든 쿼리가 고정된 시간대에서 돈다. 운영 코드(typeorm.config.ts)는 바꾸지 않는다.
 */
export const sessionTimeZonePinnedMysql2 = {
  ...mysql2,
  createPool(options: mysql2.PoolOptions) {
    const pool = mysql2.createPool(options);
    pool.on('connection', (connection) => {
      connection.query(`SET time_zone = '${DB_TEST_SESSION_TIME_ZONE}'`);
    });
    return pool;
  },
};

/**
 * 테스트용 TypeORM 옵션. 운영 설정(src/config/typeorm.config.ts의 buildMainDbConnectionOptions)과 같게 두고
 * 접속 정보와 MySQL 세션 시간대 고정만 다르다. typeorm.config.ts를 직접 import하지 않는 것은 그 파일이 .env를 읽기 때문이다
 * (테스트는 DB_TEST_*만 쓴다). typeorm.config.ts의 옵션(timezone, dateStrings, extra 등)을 바꾸면 여기도 맞춘다.
 */
export function buildDbTestDataSourceOptions(
  connection = resolveDbTestConnection(),
): DataSourceOptions {
  assertEntityDbType(connection.type);
  const common = {
    host: connection.host,
    port: connection.port,
    username: connection.username,
    password: connection.password,
    database: connection.database,
    entities: [join(__dirname, '../../src/**/*.entity.{js,ts}')],
    migrations: [
      join(__dirname, `../../src/${migrationsDirName(connection.type)}/*.ts`),
    ],
    migrationsTableName: migrationsTableName(connection.type),
    namingStrategy: new MeloNamingStrategy(),
    synchronize: false,
    migrationsRun: false,
  };
  if (connection.type === 'postgres') {
    return {
      type: 'postgres',
      ...common,
      extra: { options: `-c TimeZone=${DB_TEST_POSTGRES_TIME_ZONE}` },
      subscribers: [PostgresIntegerRoundingSubscriber],
    };
  }
  return {
    type: 'mysql',
    driver: sessionTimeZonePinnedMysql2,
    // 운영은 connectorPackage를 지정하지 않아 'mysql'을 찾다가 없어서 'mysql2'로 대체된다. 결과가 같도록 명시한다.
    connectorPackage: 'mysql2',
    ...common,
  };
}
