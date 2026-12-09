import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  buildMainDbConnectionOptions,
  postgresSslOptions,
} from './typeorm.config';

describe('typeorm.config(#80)', () => {
  it('MySQL 연결 옵션: 기록 테이블 migrations, DB_PORT가 없으면 3306, PostgreSQL 전용 옵션 없음', () => {
    const options = buildMainDbConnectionOptions({
      DB_HOST: '127.0.0.1',
      DB_NAME: 'melo_dev_80',
    });
    expect(options).toMatchObject({
      type: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      database: 'melo_dev_80',
      migrationsTableName: 'migrations',
    });
    expect(options).not.toHaveProperty('ssl');
    expect(options).not.toHaveProperty('extra');
    // 정수 반올림 subscriber는 PostgreSQL 전용(MySQL은 DB가 반올림한다)
    expect(options).not.toHaveProperty('subscribers');
  });

  describe('postgresSslOptions', () => {
    let dir: string;
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'melo-ssl-'));
    });
    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('DB_SSL이 꺼져 있으면 TLS를 쓰지 않는다', () => {
      expect(postgresSslOptions({})).toBeUndefined();
      expect(
        postgresSslOptions({ DB_SSL_CA_PATH: '/없는/파일.pem' }),
      ).toBeUndefined();
    });

    it('CA 파일이 있으면 그 CA로 검증한다', () => {
      const ca = join(dir, 'ca.pem');
      writeFileSync(ca, 'fake-ca');
      expect(
        postgresSslOptions({ DB_SSL: 'true', DB_SSL_CA_PATH: ca }),
      ).toEqual({ ca: 'fake-ca', rejectUnauthorized: true });
    });

    it('CA 경로를 적었는데 파일이 없으면 검증 없이 연결하지 않고 던진다', () => {
      expect(() =>
        postgresSslOptions({
          DB_SSL: 'true',
          DB_SSL_CA_PATH: join(dir, 'missing.pem'),
        }),
      ).toThrow('DB_SSL_CA_PATH');
    });

    it('CA 경로가 없으면 DB_SSL_REJECT_UNAUTHORIZED를 따른다(기본 검증 안 함)', () => {
      expect(postgresSslOptions({ DB_SSL: 'true' })).toEqual({
        rejectUnauthorized: false,
      });
      expect(
        postgresSslOptions({
          DB_SSL: 'true',
          DB_SSL_REJECT_UNAUTHORIZED: 'true',
        }),
      ).toEqual({ rejectUnauthorized: true });
    });
  });
});
