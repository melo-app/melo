import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { createDbTestApp, createDbTestUser } from './db-test-app';
import { insertReturningId, sql } from './db-test-sql';

// 정수 컬럼에 소수가 올 때 두 DB의 결과가 같은지 고정한다(#80 코드 리뷰).
// DTO가 @IsNumber()만 검사하는 정수 필드(운동 세트 set_order·reps 등)에 소수가 오면 MySQL은 반올림해 저장한다(0.5는 0에서 먼 쪽).
// PostgreSQL은 그대로면 오류(500)라서 PostgresIntegerRoundingSubscriber가 저장 직전에 같은 규칙으로 반올림한다.
describe('정수 컬럼 소수 입력(운동 세트 reps)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let workoutId: number;

  beforeAll(async () => {
    ({ app, dataSource } = await createDbTestApp());
    workoutId = await insertReturningId(
      dataSource,
      "INSERT INTO `workout` (`name`, `workout_type`) VALUES ('테스트 벤치프레스', 'weight')",
    );
  });

  afterAll(async () => {
    await app?.close();
  });

  it('reps 12.5·2.5는 13·3으로 저장되고 201로 응답한다', async () => {
    const user = await createDbTestUser(dataSource);
    await request(app.getHttpServer())
      .post('/home/registerWorkout')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        date: '2026-03-31',
        workout_id: workoutId,
        workout_duration: 30,
        burned_calories: 100,
        workout_type: 'weight',
        set_list: [
          { set_order: 1, weight: 40, reps: 12.5 },
          { set_order: 2, weight: 40, reps: 2.5 },
        ],
      })
      .expect(201);

    const rows = await dataSource.query(
      sql(`SELECT s.\`set_order\`, s.\`reps\`
         FROM \`workout_record_set\` s
         JOIN \`workout_record\` r ON r.\`id\` = s.\`workoutRecordId\`
        WHERE r.\`userId\` = ? ORDER BY s.\`set_order\``),
      [user.id],
    );
    expect(
      rows.map((row) => [Number(row.set_order), Number(row.reps)]),
    ).toEqual([
      [1, 13],
      [2, 3],
    ]);
  });
});
