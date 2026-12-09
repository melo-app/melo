import {
  assertMigrationOutputDir,
  defaultDbPort,
  migrationsDirName,
  migrationsTableName,
  resolveDbType,
} from './db-type';

describe('db-type(#80)', () => {
  it('DB_TYPE: 비우면 mysql, mysql·postgres만 받고 그 밖의 값은 던진다', () => {
    expect(resolveDbType({})).toBe('mysql');
    expect(resolveDbType({ DB_TYPE: ' ' })).toBe('mysql');
    expect(resolveDbType({ DB_TYPE: 'mysql' })).toBe('mysql');
    expect(resolveDbType({ DB_TYPE: 'postgres' })).toBe('postgres');
    expect(() => resolveDbType({ DB_TYPE: 'Postgres' })).toThrow('DB_TYPE');
    expect(() => resolveDbType({ DB_TYPE: 'postgresql' })).toThrow('DB_TYPE');
  });

  it('DB 종류별 기본 포트·마이그레이션 폴더·기록 테이블(운영 MySQL은 기존 이름 그대로)', () => {
    expect([
      defaultDbPort('mysql'),
      migrationsDirName('mysql'),
      migrationsTableName('mysql'),
    ]).toEqual([3306, 'migrations', 'migrations']);
    expect([
      defaultDbPort('postgres'),
      migrationsDirName('postgres'),
      migrationsTableName('postgres'),
    ]).toEqual([5432, 'migrations-postgres', 'migrations_postgres']);
  });

  describe('assertMigrationOutputDir', () => {
    const argv = (...args: string[]) => [
      'node',
      'cli.js',
      '-d',
      'ds.ts',
      ...args,
    ];

    it('DB_TYPE과 같은 폴더면 통과', () => {
      expect(() =>
        assertMigrationOutputDir(
          'mysql',
          argv('migration:generate', 'src/migrations/AutoMigration'),
        ),
      ).not.toThrow();
      expect(() =>
        assertMigrationOutputDir(
          'postgres',
          argv('migration:generate', 'src/migrations-postgres/AutoMigration'),
        ),
      ).not.toThrow();
    });

    it('다른 DB 폴더면 던진다(옵션이 앞에 있어도 경로를 찾는다)', () => {
      expect(() =>
        assertMigrationOutputDir(
          'postgres',
          argv('migration:generate', 'src/migrations/AutoMigration'),
        ),
      ).toThrow('db:migration:generate:postgres');
      expect(() =>
        assertMigrationOutputDir(
          'mysql',
          argv(
            'migration:generate',
            '--pretty',
            'src/migrations-postgres/AutoMigration',
          ),
        ),
      ).toThrow('src/migrations에 만든다');
    });

    it('generate가 아니거나 두 폴더 밖이면 검사하지 않는다', () => {
      expect(() =>
        assertMigrationOutputDir('postgres', argv('migration:run')),
      ).not.toThrow();
      expect(() =>
        assertMigrationOutputDir(
          'postgres',
          argv('migration:generate', '/tmp/check/Check'),
        ),
      ).not.toThrow();
    });
  });
});
