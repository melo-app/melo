import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import {
  createDbTestApp,
  createDbTestMenu,
  createDbTestUser,
  DbTestUser,
  rawDateTime,
} from './db-test-app';
import { sql } from './db-test-sql';

// 식사 기록(meal.date: DATETIME, 서버 로컬 시간 = 운영 UTC)의 "입력 → DB 원시 값 → API 응답"을 고정한다.
// - 저장: RegisterMealRequestDto.date는 @Type(() => Date)라 'YYYY-MM-DD'는 UTC 자정, 오프셋이 붙은 문자열은 그 시각의 UTC가 된다.
//   mysql2(timezone 'local')가 Node 시간대(UTC)의 벽시계 값을 그대로 DATETIME에 쓴다.
// - 조회: getMealRecord는 new Date(date).setHours(0|23..)로 서버 로컬(UTC) 하루를, getMealRecordedDates는
//   parseDateOnly(서버 로컬 자정~23:59:59.999)와 DATE(meal.date)를 쓴다.
// 서버 시간대가 UTC가 아니면 이 값들이 모두 바뀐다. PostgreSQL에서도 같은 결과가 나와야 한다(#80).
describe('식사 기록 날짜(registerMeal → getMealRecord·getMealRecordedDates)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let menuId: number;

  beforeAll(async () => {
    ({ app, dataSource } = await createDbTestApp());
    menuId = await createDbTestMenu(dataSource, '테스트 비빔밥', 150);
  });

  afterAll(async () => {
    await app?.close();
  });

  const registerMeal = (user: DbTestUser, date: string, time: number) =>
    request(app.getHttpServer())
      .post('/home/registerMeal')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        date,
        time,
        menu_ids: [menuId],
        menu_quantities: [200],
        menu_input_modes: [1],
      })
      .expect(201);

  const getMealRecord = (user: DbTestUser, date: string) =>
    request(app.getHttpServer())
      .post('/home/getMealRecord')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ date })
      .expect(201);

  const getRecordedDates = (
    user: DbTestUser,
    startDate: string,
    endDate: string,
  ) =>
    request(app.getHttpServer())
      .post('/home/getMealRecordedDates')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ startDate, endDate })
      .expect(201);

  const selectMeals = (user: DbTestUser) =>
    dataSource.query(
      sql(`SELECT \`time\`, ${rawDateTime('`date`')} AS \`date\`, ${rawDateTime('`createdAt`')} AS \`createdAt\`, ${rawDateTime('`updatedAt`')} AS \`updatedAt\`
         FROM \`meal\` WHERE \`userId\` = ? ORDER BY \`id\``),
      [user.id],
    );

  it("'YYYY-MM-DD'는 UTC 자정으로 저장되고 같은 날짜로 조회된다", async () => {
    const user = await createDbTestUser(dataSource);
    const before = Date.now();
    await registerMeal(user, '2026-03-17', 1);
    const after = Date.now();

    const [meal] = await selectMeals(user);
    expect(meal.date).toBe('2026-03-17 00:00:00.000000');

    // createdAt·updatedAt은 DB 기본값 CURRENT_TIMESTAMP(6)(세션 시간대 +00:00)로 들어간다. Node의 UTC 시각과 같아야 한다.
    for (const column of ['createdAt', 'updatedAt'] as const) {
      const storedMs = Date.parse(`${meal[column].replace(' ', 'T')}Z`);
      expect(storedMs).toBeGreaterThanOrEqual(before - 2000);
      expect(storedMs).toBeLessThanOrEqual(after + 2000);
    }

    const record = await getMealRecord(user, '2026-03-17');
    expect(record.body.data.meal_list).toHaveLength(1);
    expect(record.body.data.meal_list[0]).toMatchObject({
      time: 1,
      // 응답의 createdAt·updatedAt은 DATETIME을 UTC로 읽은 Date의 ISO 문자열이다.
      createdAt: `${meal.createdAt.slice(0, 10)}T${meal.createdAt.slice(11, 23)}Z`,
      updatedAt: `${meal.updatedAt.slice(0, 10)}T${meal.updatedAt.slice(11, 23)}Z`,
    });

    expect(
      (await getMealRecord(user, '2026-03-16')).body.data.meal_list,
    ).toEqual([]);
    expect(
      (await getMealRecord(user, '2026-03-18')).body.data.meal_list,
    ).toEqual([]);

    const dates = await getRecordedDates(user, '2026-03-01', '2026-03-31');
    expect(dates.body.data).toEqual({ 'recorded-dates': ['2026-03-17'] });
  });

  it('KST 오프셋이 붙은 시각은 UTC로 바뀌어 저장되고, 날짜 묶음도 UTC 날짜를 따른다', async () => {
    const user = await createDbTestUser(dataSource);
    // KST 3/18 08:00 = UTC 3/17 23:00
    await registerMeal(user, '2026-03-18T08:00:00+09:00', 0);
    // KST 3/18 09:30 = UTC 3/18 00:30
    await registerMeal(user, '2026-03-18T09:30:00+09:00', 1);

    const meals = await selectMeals(user);
    expect(meals.map((meal) => [meal.time, meal.date])).toEqual([
      [0, '2026-03-17 23:00:00.000000'],
      [1, '2026-03-18 00:30:00.000000'],
    ]);

    // 'YYYY-MM-DD' 조회는 UTC 하루(00:00:00.000~23:59:59.999)다. KST로는 같은 날 아침이 다른 날로 나뉜다.
    const day17 = await getMealRecord(user, '2026-03-17');
    expect(day17.body.data.meal_list.map((meal) => meal.time)).toEqual([0]);
    const day18 = await getMealRecord(user, '2026-03-18');
    expect(day18.body.data.meal_list.map((meal) => meal.time)).toEqual([1]);

    // 조회 날짜에 KST 오프셋을 붙이면 UTC로 전날 15:00이 되고 setHours(0)으로 전날(UTC) 하루를 본다.
    const day18Kst = await getMealRecord(user, '2026-03-18T00:00:00+09:00');
    expect(day18Kst.body.data.meal_list.map((meal) => meal.time)).toEqual([0]);

    // DATE(meal.date)는 저장된 UTC 벽시계 값의 날짜다.
    const dates = await getRecordedDates(user, '2026-03-17', '2026-03-18');
    expect(dates.body.data['recorded-dates']).toEqual([
      '2026-03-17',
      '2026-03-18',
    ]);
    const onlyDay18 = await getRecordedDates(user, '2026-03-18', '2026-03-18');
    expect(onlyDay18.body.data['recorded-dates']).toEqual(['2026-03-18']);
  });

  it('같은 날짜·끼니로 다시 저장하면 같은 행을 갱신하고 date는 그대로다', async () => {
    const user = await createDbTestUser(dataSource);
    await registerMeal(user, '2026-03-20', 2);
    const [first] = await selectMeals(user);
    await registerMeal(user, '2026-03-20', 2);
    const meals = await selectMeals(user);

    expect(meals).toHaveLength(1);
    expect(meals[0].date).toBe('2026-03-20 00:00:00.000000');
    expect(meals[0].createdAt).toBe(first.createdAt);
    // 갱신 시 updatedAt은 서비스가 new Date()(Node UTC)로 넣는다.
    expect(meals[0].updatedAt >= first.updatedAt).toBe(true);
  });

  it('범위 경계: endDate 23:59:59까지 포함하고 다음 날 00:00은 뺀다', async () => {
    const user = await createDbTestUser(dataSource);
    await dataSource.query(
      sql(`INSERT INTO \`meal\` (\`date\`, \`time\`, \`userId\`) VALUES
         ('2026-04-30 23:59:59', 0, ?),
         ('2026-05-01 00:00:00', 1, ?)`),
      [user.id, user.id],
    );

    const april = await getRecordedDates(user, '2026-04-01', '2026-04-30');
    expect(april.body.data['recorded-dates']).toEqual(['2026-04-30']);
    const may = await getRecordedDates(user, '2026-05-01', '2026-05-31');
    expect(may.body.data['recorded-dates']).toEqual(['2026-05-01']);

    const lastDay = await getMealRecord(user, '2026-04-30');
    expect(lastDay.body.data.meal_list.map((meal) => meal.time)).toEqual([0]);
  });
});
