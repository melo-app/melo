import { DataSource } from 'typeorm';
import { buildDbTestDataSourceOptions, DB_TEST_TYPE } from './db-test-config';

// 마이그레이션 전체를 적용한 스키마의 날짜·시각 컬럼 목록(타입, 정밀도, NULL 허용, 기본값, ON UPDATE)을 고정한다.
// PostgreSQL 이전(#80)에서 컬럼마다 대응 타입을 정한 기준 목록이고, 마이그레이션이 날짜 컬럼을 바꾸면 여기서 드러난다.
// DB마다 describe를 따로 두고, 지금 DB(DB_TEST_TYPE)가 아닌 쪽은 skip한다. skip한 테스트의 스냅샷은 obsolete로 세지 않으므로
// CI(--ci)에서 다른 DB의 스냅샷 때문에 실패하지 않는다.
// 세션 시간대와 함께 서버 버전에 따라 달라지는 값(예: 기본값 표기)은 넣지 않는다.
type DateColumnRow = {
  table_name: string;
  column_name: string;
  column_type: string;
  is_nullable: string;
  column_default: string | null;
  extra: string;
};

const MYSQL_DATE_COLUMNS_SQL = `
  SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name, COLUMN_TYPE AS column_type,
         IS_NULLABLE AS is_nullable, COLUMN_DEFAULT AS column_default, EXTRA AS extra
    FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND DATA_TYPE IN ('date', 'datetime', 'timestamp', 'time', 'year')
     AND TABLE_NAME <> 'migrations'
   ORDER BY TABLE_NAME, ORDINAL_POSITION`;

// PostgreSQL에는 ON UPDATE가 없다(updatedAt은 TypeORM이 저장·수정 때 넣는다). extra는 빈 값.
const POSTGRES_DATE_COLUMNS_SQL = `
  SELECT table_name, column_name,
         CASE WHEN data_type = 'date' THEN 'date'
              ELSE replace(data_type, 'timestamp', 'timestamp(' || datetime_precision || ')') END AS column_type,
         is_nullable, column_default, '' AS extra
    FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND data_type IN ('date', 'timestamp without time zone', 'timestamp with time zone',
                       'time without time zone', 'time with time zone')
     AND table_name <> 'migrations_postgres'
   ORDER BY table_name, ordinal_position`;

function formatDateColumns(rows: DateColumnRow[]): string[] {
  return rows.map((row) => {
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
}

function useDataSource(): () => DataSource {
  let dataSource: DataSource;
  beforeAll(async () => {
    dataSource = new DataSource(buildDbTestDataSourceOptions());
    await dataSource.initialize();
  });
  afterAll(async () => {
    await dataSource?.destroy();
  });
  return () => dataSource;
}

(DB_TEST_TYPE === 'mysql' ? describe : describe.skip)(
  '날짜 컬럼 스키마(MySQL, 마이그레이션 적용 후)',
  () => {
    const dataSource = useDataSource();

    it('세션 시간대는 +00:00으로 고정된다', async () => {
      const [row] = await dataSource().query(
        'SELECT @@session.time_zone AS tz, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS offset_seconds',
      );
      expect({ tz: row.tz, offset: Number(row.offset_seconds) }).toEqual({
        tz: '+00:00',
        offset: 0,
      });
    });

    it('date·datetime·timestamp·time 컬럼 목록', async () => {
      const rows: DateColumnRow[] = await dataSource().query(
        MYSQL_DATE_COLUMNS_SQL,
      );
      expect(formatDateColumns(rows)).toMatchSnapshot();
    });
  },
);

(DB_TEST_TYPE === 'postgres' ? describe : describe.skip)(
  '날짜 컬럼 스키마(PostgreSQL, 마이그레이션 적용 후)',
  () => {
    const dataSource = useDataSource();

    it('세션 시간대는 UTC로 고정된다', async () => {
      const [row] = await dataSource().query(
        `SELECT current_setting('TimeZone') AS tz,
                EXTRACT(EPOCH FROM (LOCALTIMESTAMP - (now() AT TIME ZONE 'UTC'))) AS offset_seconds`,
      );
      expect({ tz: row.tz, offset: Number(row.offset_seconds) }).toEqual({
        tz: 'UTC',
        offset: 0,
      });
    });

    it('date·datetime·timestamp·time 컬럼 목록', async () => {
      const rows: DateColumnRow[] = await dataSource().query(
        POSTGRES_DATE_COLUMNS_SQL,
      );
      expect(formatDateColumns(rows)).toMatchSnapshot();
    });
  },
);
