import 'dotenv/config';
import { DataSource } from 'typeorm';
import { assertMigrationOutputDir, migrationsDirName } from './db-type';
import { buildMainDbConnectionOptions } from './typeorm.config';

// 마이그레이션 CLI용 DataSource(npm run db:migration:*, 운영은 deploy/migrate-ec2.sh가 dist의 JS로 실행).
// 엔티티·마이그레이션 경로는 cwd(apps/backend) 기준이다. DB_TYPE에 따라 마이그레이션 폴더와 기록 테이블이 달라진다:
//   mysql    src/migrations           migrations
//   postgres src/migrations-postgres  migrations_postgres
const isTsRuntime = __filename.endsWith('.ts');
const connection = buildMainDbConnectionOptions();
const migrationsDir = migrationsDirName(connection.type);

// migration:generate의 출력 폴더가 DB_TYPE과 다르면 막는다(PostgreSQL DDL이 MySQL 폴더에 들어가는 사고 방지).
// mysql은 npm run db:migration:generate, postgres는 npm run db:migration:generate:postgres.
assertMigrationOutputDir(connection.type, process.argv);

export default new DataSource({
  ...connection,
  entities: [isTsRuntime ? 'src/**/*.entity.ts' : 'dist/**/*.entity.js'],
  migrations: [
    isTsRuntime ? `src/${migrationsDir}/*.ts` : `dist/${migrationsDir}/*.js`,
  ],
});
