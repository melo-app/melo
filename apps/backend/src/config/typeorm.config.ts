import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import * as dotenv from 'dotenv';
import { existsSync, readFileSync } from 'fs';
import { DataSourceOptions } from 'typeorm';
import { assertEntityDbType } from './db-column-types';
import {
  DbType,
  defaultDbPort,
  migrationsTableName,
  resolveDbType,
} from './db-type';
import { MeloNamingStrategy } from './melo-naming-strategy';

// .env 파일 로드
dotenv.config();

// PostgreSQL 연결마다 세션 시간대를 UTC로 고정한다(#80 결정 4).
// createdAt 기본값 now()와 TypeORM이 수정 때 넣는 CURRENT_TIMESTAMP가 세션 시간대로 timestamp 컬럼에 들어가기 때문이다.
// 지금 MySQL(RDS 기본값 UTC로 가정, #79)과 같은 값을 내려면 서버 설정과 상관없이 UTC여야 한다.
// MySQL 연결은 바꾸지 않는다(운영 동작 그대로).
export const POSTGRES_SESSION_TIME_ZONE = 'UTC';

const isEnabled = (value: string | undefined): boolean =>
  ['1', 'true', 'yes', 'y'].includes((value ?? '').toLowerCase());

/** PostgreSQL 주 DB의 TLS 옵션. 벡터 DB(VECTOR_DB_SSL*)와 같은 규칙이다. MySQL에는 쓰지 않는다. */
function postgresSslOptions(env: NodeJS.ProcessEnv) {
  if (!isEnabled(env.DB_SSL)) return undefined;
  const caPath = env.DB_SSL_CA_PATH;
  if (caPath && existsSync(caPath)) {
    return { ca: readFileSync(caPath).toString(), rejectUnauthorized: true };
  }
  return { rejectUnauthorized: isEnabled(env.DB_SSL_REJECT_UNAUTHORIZED) };
}

/**
 * 주 DB 연결 옵션(앱·마이그레이션 CLI가 함께 쓴다). 엔티티·마이그레이션 경로는 부르는 쪽이 정한다.
 * MySQL 옵션은 이전과 같다(type·접속 정보·migrationsTableName 'migrations'). 바뀐 것은 기본 이름 규칙을
 * MeloNamingStrategy로 둔 것뿐이고, 이 규칙은 water_setting의 unique 이름 하나만 실제 스키마 이름으로 돌려준다.
 */
export function buildMainDbConnectionOptions(
  env: NodeJS.ProcessEnv = process.env,
): DataSourceOptions & { type: DbType } {
  const dbType = resolveDbType(env);
  assertEntityDbType(dbType);
  const common = {
    host: env.DB_HOST,
    port: Number(env.DB_PORT || defaultDbPort(dbType)),
    username: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    migrationsTableName: migrationsTableName(dbType),
    namingStrategy: new MeloNamingStrategy(),
  };
  if (dbType === 'postgres') {
    return {
      type: 'postgres',
      ...common,
      ssl: postgresSslOptions(env),
      // pg가 연결을 열 때 서버에 보내는 시작 옵션(-c 설정=값). 세션마다 SET TIME ZONE을 보내는 것과 같다.
      extra: { options: `-c TimeZone=${POSTGRES_SESSION_TIME_ZONE}` },
    };
  }
  return { type: 'mysql', ...common };
}

export const typeOrmConfig: TypeOrmModuleOptions = {
  ...buildMainDbConnectionOptions(),
  entities: [__dirname + '/../**/*.entity.{js,ts}'],
  synchronize: false,
  migrationsRun: false,
  // logging: true, // SQL 쿼리 로그를 출력할지 여부
};
