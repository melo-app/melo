// 주 DB 종류(#80). 환경변수 DB_TYPE=mysql|postgres, 기본 mysql.
// MySQL → PostgreSQL 이전 동안 코드가 두 DB를 모두 지원하고, 운영 전환·되돌리기는 .env의 DB_TYPE만 바꾼다(#13 결정 대안 A).
// 벡터 DB(VECTOR_DB_*, src/vector)는 이 값과 상관없이 항상 PostgreSQL이다.

export type DbType = 'mysql' | 'postgres';

export const DB_TYPES: readonly DbType[] = ['mysql', 'postgres'];

/** DB_TYPE을 읽는다. 비어 있으면 mysql, 그 밖의 값이면 서버가 뜨지 않게 던진다. */
export function resolveDbType(env: NodeJS.ProcessEnv = process.env): DbType {
  const raw = (env.DB_TYPE ?? '').trim();
  if (raw === '') return 'mysql';
  if ((DB_TYPES as readonly string[]).includes(raw)) return raw as DbType;
  throw new Error(
    `DB_TYPE('${raw}')을 알 수 없습니다. mysql 또는 postgres만 쓴다(비우면 mysql)`,
  );
}

/** DB_PORT가 없을 때의 기본 포트. */
export function defaultDbPort(dbType: DbType): number {
  return dbType === 'postgres' ? 5432 : 3306;
}

/** 마이그레이션 기록 테이블. MySQL은 운영 기록이 있는 기존 이름을 그대로 쓴다. */
export function migrationsTableName(dbType: DbType): string {
  return dbType === 'postgres' ? 'migrations_postgres' : 'migrations';
}

/** 마이그레이션 폴더(src·dist 기준 상대 경로). MySQL 45개는 그대로 두고 PostgreSQL은 baseline부터 따로 쌓는다. */
export function migrationsDirName(dbType: DbType): string {
  return dbType === 'postgres' ? 'migrations-postgres' : 'migrations';
}
