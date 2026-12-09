import { DataSource } from 'typeorm';
import { buildDbTestDataSourceOptions } from './db-test-config';

// 마이그레이션 전체를 적용한 스키마의 날짜·시각 컬럼 목록(타입, 정밀도, NULL 허용, 기본값, ON UPDATE)을 고정한다.
// PostgreSQL 이전(#80)에서 컬럼마다 대응 타입을 정할 때 이 목록이 기준이고, 마이그레이션이 날짜 컬럼을 바꾸면 여기서 드러난다.
// 세션 시간대(+00:00)와 함께 MySQL 서버 버전에 따라 달라지는 값(예: 기본값 표기)은 넣지 않는다.
describe('날짜 컬럼 스키마(MySQL, 마이그레이션 적용 후)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource(buildDbTestDataSourceOptions());
    await dataSource.initialize();
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  it('세션 시간대는 +00:00으로 고정된다', async () => {
    const [row] = await dataSource.query(
      'SELECT @@session.time_zone AS tz, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS offset_seconds',
    );
    expect({ tz: row.tz, offset: Number(row.offset_seconds) }).toEqual({
      tz: '+00:00',
      offset: 0,
    });
  });

  it('date·datetime·timestamp·time 컬럼 목록', async () => {
    const rows: Array<{
      table_name: string;
      column_name: string;
      column_type: string;
      is_nullable: string;
      column_default: string | null;
      extra: string;
    }> = await dataSource.query(
      `SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name, COLUMN_TYPE AS column_type,
              IS_NULLABLE AS is_nullable, COLUMN_DEFAULT AS column_default, EXTRA AS extra
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND DATA_TYPE IN ('date', 'datetime', 'timestamp', 'time', 'year')
          AND TABLE_NAME <> 'migrations'
        ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    );

    const lines = rows.map((row) => {
      const parts = [
        `${row.table_name}.${row.column_name}`,
        row.column_type,
        row.is_nullable === 'YES' ? 'NULL' : 'NOT NULL',
      ];
      if (row.column_default !== null) {
        parts.push(`DEFAULT ${row.column_default}`);
      }
      const extra = row.extra.replace(/DEFAULT_GENERATED\s*/i, '').trim();
      if (extra) parts.push(extra);
      return parts.join(' | ');
    });

    expect(lines).toMatchSnapshot();
  });
});
