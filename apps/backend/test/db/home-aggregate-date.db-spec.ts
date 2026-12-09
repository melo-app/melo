import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import {
  createDbTestApp,
  createDbTestMenu,
  createDbTestUser,
  createDbTestUserInfo,
  DbTestUser,
  rawDate,
  rawDateTime,
} from './db-test-app';
import { insertReturningId, sql } from './db-test-sql';

// 홈 일별 집계의 "입력 → DB 원시 값 → API 응답"을 고정한다.
// - DATETIME 컬럼(meal.date, weight_steps.date): 조회 범위를 parseDateOnly(서버 로컬 = UTC 자정~23:59:59.999)나
//   new Date(date).setHours(...)로 만들고, 날짜 키는 formatDateOnly(서버 로컬 getter)로 만든다.
// - DATE 컬럼(water_intake.date, workout_record.date): 'YYYY-MM-DD' 문자열로 저장·비교하고 그대로 응답한다.
describe('홈 일별 집계 날짜(monthlyCalendar·recent30DaysAnalysis·체중·걸음·물)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let menuId: number;
  let workoutId: number;

  beforeAll(async () => {
    ({ app, dataSource } = await createDbTestApp());
    menuId = await createDbTestMenu(dataSource, '테스트 닭가슴살', 150);
    workoutId = await insertReturningId(
      dataSource,
      "INSERT INTO `workout` (`name`, `workout_type`) VALUES ('테스트 걷기', 'cardio')",
    );
  });

  afterAll(async () => {
    await app?.close();
  });

  const post = (user: DbTestUser, path: string, body: object) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${user.token}`)
      .send(body)
      .expect(201);

  // 200g × 150kcal/100g = 300kcal
  const registerMeal = (user: DbTestUser, date: string, time: number) =>
    post(user, '/home/registerMeal', {
      date,
      time,
      menu_ids: [menuId],
      menu_quantities: [200],
      menu_input_modes: [1],
    });

  describe('섭취 칼로리: 월별 캘린더와 30일 분석', () => {
    let user: DbTestUser;

    beforeAll(async () => {
      user = await createDbTestUser(dataSource);
      await createDbTestUserInfo(dataSource, user.id);
      await registerMeal(user, '2026-03-17', 1);
      // KST 4/1 08:30 = UTC 3/31 23:30 → 3월 31일로 묶인다.
      await registerMeal(user, '2026-04-01T08:30:00+09:00', 0);
    });

    it('DB에는 UTC 벽시계 값으로 저장된다', async () => {
      const rows = await dataSource.query(
        sql(
          `SELECT ${rawDateTime('`date`')} AS \`date\` FROM \`meal\` WHERE \`userId\` = ? ORDER BY \`date\``,
        ),
        [user.id],
      );
      expect(rows.map((row) => row.date)).toEqual([
        '2026-03-17 00:00:00.000000',
        '2026-03-31 23:30:00.000000',
      ]);
    });

    it('월별 캘린더(intake)는 UTC 날짜로 묶는다', async () => {
      const march = await post(user, '/home/monthlyCalendar', {
        date: '2026-03',
        mode: 'intake',
      });
      expect(march.body.data).toEqual([
        { date: '2026-03-17', calories: 300 },
        { date: '2026-03-31', calories: 300 },
      ]);

      const april = await post(user, '/home/monthlyCalendar', {
        date: '2026-04',
        mode: 'intake',
      });
      expect(april.body.data).toEqual([]);
    });

    it('30일 분석(intake)은 기준일 포함 30일(UTC 하루 단위)이다', async () => {
      const lastDay = await post(user, '/home/recent30DaysAnalysis', {
        date: '2026-03-31',
        mode: 'intake',
      });
      expect(lastDay.body.data).toEqual([
        { date: '2026-03-17', intake_calories: 300 },
        { date: '2026-03-31', intake_calories: 300 },
      ]);

      const dayBefore = await post(user, '/home/recent30DaysAnalysis', {
        date: '2026-03-30',
        mode: 'intake',
      });
      expect(dayBefore.body.data).toEqual([
        { date: '2026-03-17', intake_calories: 300 },
      ]);

      // 시작일 경계: 4/15 기준 → 3/17 00:00부터 포함, 4/16 기준 → 3/18부터라 3/17 제외
      const startIncluded = await post(user, '/home/recent30DaysAnalysis', {
        date: '2026-04-15',
        mode: 'intake',
      });
      expect(startIncluded.body.data).toEqual([
        { date: '2026-03-17', intake_calories: 300 },
        { date: '2026-03-31', intake_calories: 300 },
      ]);
      const startExcluded = await post(user, '/home/recent30DaysAnalysis', {
        date: '2026-04-16',
        mode: 'intake',
      });
      expect(startExcluded.body.data).toEqual([
        { date: '2026-03-31', intake_calories: 300 },
      ]);
    });
  });

  describe('체중·걸음(weight_steps.date: DATETIME)', () => {
    it("'YYYY-MM-DD'는 UTC 자정으로 저장되고 체중·걸음이 같은 행을 쓴다", async () => {
      const user = await createDbTestUser(dataSource);
      await post(user, '/home/registerWeight', {
        date: '2026-03-17',
        weight: 70.5,
      });
      await post(user, '/home/registerSteps', {
        date: '2026-03-17',
        steps: 8000,
      });

      const rows = await dataSource.query(
        sql(
          `SELECT ${rawDateTime('`date`')} AS \`date\`, \`weight\`, \`steps\` FROM \`weight_steps\` WHERE \`userId\` = ?`,
        ),
        [user.id],
      );
      expect(rows).toEqual([
        { date: '2026-03-17 00:00:00.000000', weight: 70.5, steps: 8000 },
      ]);

      const day = await post(user, '/home/weightSteps', { date: '2026-03-17' });
      expect(day.body.data).toEqual({ weight: 70.5, steps: 8000 });
      const nextDay = await post(user, '/home/weightSteps', {
        date: '2026-03-18',
      });
      expect(nextDay.body.data).toEqual({ weight: null, steps: null });
    });

    it('KST 아침(UTC 전날)에 보낸 체중은 UTC 전날 행을 덮어쓴다', async () => {
      const user = await createDbTestUser(dataSource);
      await post(user, '/home/registerWeight', {
        date: '2026-03-17',
        weight: 70,
      });
      // KST 3/18 08:00 = UTC 3/17 23:00 → UTC 3/17 하루 범위에서 기존 행을 찾아 갱신한다(새 행을 만들지 않는다).
      await post(user, '/home/registerWeight', {
        date: '2026-03-18T08:00:00+09:00',
        weight: 71,
      });

      const rows = await dataSource.query(
        sql(
          `SELECT ${rawDateTime('`date`')} AS \`date\`, \`weight\` FROM \`weight_steps\` WHERE \`userId\` = ?`,
        ),
        [user.id],
      );
      expect(rows).toEqual([
        { date: '2026-03-17 00:00:00.000000', weight: 71 },
      ]);

      const monthly = await post(user, '/home/monthlyCalendar', {
        date: '2026-03',
        mode: 'weight',
      });
      expect(monthly.body.data).toEqual([{ date: '2026-03-17', weight: 71 }]);
    });
  });

  describe('물·운동(DATE 컬럼)', () => {
    it('물 섭취: DATE 문자열 그대로 저장·조회·응답한다', async () => {
      const user = await createDbTestUser(dataSource);
      await post(user, '/home/water/register', {
        date: '2026-03-31',
        water_intake: 500,
      });

      const rows = await dataSource.query(
        sql(
          `SELECT ${rawDate('`date`')} AS \`date\`, \`amount_ml\` FROM \`water_intake\` WHERE \`userId\` = ?`,
        ),
        [user.id],
      );
      expect(rows).toEqual([{ date: '2026-03-31', amount_ml: 500 }]);

      const day = await post(user, '/home/water', { date: '2026-03-31' });
      expect(day.body.data).toEqual({ cup_size: 100, water_intake: 500 });

      const monthly = await post(user, '/home/monthlyCalendar', {
        date: '2026-03',
        mode: 'water',
      });
      expect(monthly.body.data).toEqual([
        { date: '2026-03-31', water_intake: 500 },
      ]);
      const april = await post(user, '/home/monthlyCalendar', {
        date: '2026-04',
        mode: 'water',
      });
      expect(april.body.data).toEqual([]);
    });

    it('운동 기록: DATE 컬럼은 문자열 범위로 묶고 그대로 응답한다', async () => {
      const user = await createDbTestUser(dataSource);
      await dataSource.query(
        sql(`INSERT INTO \`workout_record\` (\`date\`, \`workout_duration\`, \`burned_calories\`, \`workout_type\`, \`userId\`, \`workoutId\`)
         VALUES ('2026-03-01', 30, 100, 'cardio', ?, ?),
                ('2026-03-31', 30, 123.4, 'cardio', ?, ?),
                ('2026-04-01', 30, 50, 'cardio', ?, ?)`),
        [user.id, workoutId, user.id, workoutId, user.id, workoutId],
      );

      const monthly = await post(user, '/home/monthlyCalendar', {
        date: '2026-03',
        mode: 'workout',
      });
      expect(monthly.body.data).toEqual([
        { date: '2026-03-01', burned_calories: 100 },
        { date: '2026-03-31', burned_calories: 123.4 },
      ]);
    });
  });
});
