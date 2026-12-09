import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import {
  createDbTestApp,
  createDbTestUser,
  DbTestUser,
  rawDate,
  useFakeNow,
} from './db-test-app';
import { sql } from './db-test-sql';

// 생리주기(menstrual_record.date, menstrual_cycle.start_date·end_date: DATE)의 "입력 → DB 원시 값 → API 응답"을 고정한다.
// - 날짜는 'YYYY-MM-DD' 문자열로만 다루고(UTC 자정 기준 계산), DB에도 DATE로 그대로 들어간다. 서버 시간대와 상관없다.
// - menstrual_cycle.is_end만 KST 오늘(getKoreanDateString)과 비교한다: end_date < KST 오늘이면 true.
describe('생리주기 날짜(records/save → records)', () => {
  let app: INestApplication;
  let dataSource: DataSource;

  beforeAll(async () => {
    ({ app, dataSource } = await createDbTestApp());
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(async () => {
    await app?.close();
  });

  const save = (user: DbTestUser, addRanges: object[], removeRanges = []) =>
    request(app.getHttpServer())
      .post('/menstrual/records/save')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ add_ranges: addRanges, remove_ranges: removeRanges })
      .expect(201);

  const getRecords = (user: DbTestUser, from: string, to: string) =>
    request(app.getHttpServer())
      .post('/menstrual/records')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ from_date: from, to_date: to })
      .expect(201);

  // is_end는 MySQL(tinyint(1))이 1/0, PostgreSQL(boolean)이 true/false로 돌려줘서 숫자로 맞춘다.
  const selectCycles = async (user: DbTestUser) =>
    (
      await dataSource.query(
        sql(`SELECT ${rawDate('`start_date`')} AS \`start_date\`, ${rawDate('`end_date`')} AS \`end_date\`, \`is_end\`
         FROM \`menstrual_cycle\` WHERE \`userId\` = ? ORDER BY \`start_date\``),
        [user.id],
      )
    ).map((row) => ({ ...row, is_end: Number(row.is_end) }));

  it('날짜 구간은 DATE 문자열 그대로 저장되고 그대로 응답한다', async () => {
    const user = await createDbTestUser(dataSource);
    useFakeNow('2026-12-20T00:00:00.000Z');
    await save(user, [
      { start_date: '2026-11-29', end_date: '2026-12-02' },
      { start_date: '2026-12-10', end_date: '2026-12-11' },
    ]);

    const records = await dataSource.query(
      sql(
        `SELECT ${rawDate('`date`')} AS \`date\` FROM \`menstrual_record\` WHERE \`userId\` = ? ORDER BY \`date\``,
      ),
      [user.id],
    );
    expect(records.map((row) => row.date)).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-10',
      '2026-12-11',
    ]);
    expect(await selectCycles(user)).toEqual([
      { start_date: '2026-11-29', end_date: '2026-12-02', is_end: 1 },
      { start_date: '2026-12-10', end_date: '2026-12-11', is_end: 1 },
    ]);

    // 조회 구간과 겹치는 구간을 통째로 돌려주고, 조회 시작일 전에 끝난 구간이 있으면 has_older
    const december = await getRecords(user, '2026-12-01', '2026-12-31');
    expect(december.body.data).toEqual({
      recorded_ranges: [
        { start_date: '2026-11-29', end_date: '2026-12-02' },
        { start_date: '2026-12-10', end_date: '2026-12-11' },
      ],
      has_older: false,
    });
    const afterFirst = await getRecords(user, '2026-12-03', '2026-12-31');
    expect(afterFirst.body.data).toEqual({
      recorded_ranges: [{ start_date: '2026-12-10', end_date: '2026-12-11' }],
      has_older: true,
    });
  });

  it('is_end는 KST 오늘 기준이다(UTC 15:00 = KST 다음 날 00:00에 바뀐다)', async () => {
    // KST 12/5 23:59:59 → KST 오늘 12/5, end_date 12/5는 아직 끝나지 않음
    const beforeMidnight = await createDbTestUser(dataSource);
    useFakeNow('2026-12-05T14:59:59.000Z');
    await save(beforeMidnight, [
      { start_date: '2026-12-01', end_date: '2026-12-05' },
    ]);
    expect(await selectCycles(beforeMidnight)).toEqual([
      { start_date: '2026-12-01', end_date: '2026-12-05', is_end: 0 },
    ]);

    // KST 12/6 00:00(UTC로는 아직 12/5) → KST 오늘 12/6, end_date 12/5는 끝난 주기
    const afterMidnight = await createDbTestUser(dataSource);
    useFakeNow('2026-12-05T15:00:00.000Z');
    await save(afterMidnight, [
      { start_date: '2026-12-01', end_date: '2026-12-05' },
    ]);
    expect(await selectCycles(afterMidnight)).toEqual([
      { start_date: '2026-12-01', end_date: '2026-12-05', is_end: 1 },
    ]);
  });
});
