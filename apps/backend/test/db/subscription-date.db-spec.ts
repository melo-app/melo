import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import {
  createDbTestApp,
  createDbTestUser,
  createDbTestUserInfo,
  DbTestUser,
  rawDateTime,
  useFakeNow,
} from './db-test-app';
import { sql } from './db-test-sql';

// 구독 코드·구독 만료 판정의 "입력 → DB 원시 값 → API 응답"을 고정한다.
// - subscription_code.starts_at·expires_at(DATETIME, NULL 허용): 관리자 API가 ISO 문자열을 new Date()로 받아 UTC로 저장한다.
// - user_subscription.starts_at·expires_at(DATETIME): 코드 등록 시 서버 시각(new Date())과 +benefit_days(setDate, 서버 로컬 = UTC)로 만든다.
//   DATETIME은 소수 초가 없어 밀리초가 반올림된다.
// - 만료 판정: hasActiveSubscription이 expires_at > new Date()(MoreThan)로 DB에서 비교한다.
describe('구독 날짜(구독 코드 발급·등록·만료 판정)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let admin: DbTestUser;
  let codeSequence = 0;

  beforeAll(async () => {
    ({ app, dataSource } = await createDbTestApp());
    admin = await createDbTestUser(dataSource, 'ADMIN');
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(async () => {
    await app?.close();
  });

  const nextCode = () => {
    codeSequence += 1;
    return `DBTEST${process.pid}X${codeSequence}`;
  };

  const createCode = (body: object) =>
    request(app.getHttpServer())
      .post('/adminAuth/subscriptionCodes')
      .set('Authorization', `Bearer ${admin.token}`)
      .send(body)
      .expect(201);

  const registerSubCode = (user: DbTestUser, subCode: string) =>
    request(app.getHttpServer())
      .post('/profile/registerSubCode')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ subCode });

  const getProfile = (user: DbTestUser) =>
    request(app.getHttpServer())
      .get('/profile/getProfile')
      .set('Authorization', `Bearer ${user.token}`)
      .expect(200);

  const newUserWithInfo = async () => {
    const user = await createDbTestUser(dataSource);
    await createDbTestUserInfo(dataSource, user.id);
    return user;
  };

  it('구독 코드 시작·만료 시각은 UTC로 저장되고 같은 순간을 ISO(Z)로 응답한다', async () => {
    const code = nextCode();
    const created = await createCode({
      code,
      starts_at: '2026-05-23T00:00:00.000Z',
      // KST 6/1 00:00 = UTC 5/31 15:00
      expires_at: '2026-06-01T00:00:00+09:00',
      benefit_days: 30,
    });

    expect(created.body.data).toMatchObject({
      code,
      starts_at: '2026-05-23T00:00:00.000Z',
      expires_at: '2026-05-31T15:00:00.000Z',
    });

    const [row] = await dataSource.query(
      sql(`SELECT ${rawDateTime('`starts_at`')} AS \`starts_at\`, ${rawDateTime('`expires_at`')} AS \`expires_at\`
         FROM \`subscription_code\` WHERE \`code\` = ?`),
      [code],
    );
    expect(row).toEqual({
      starts_at: '2026-05-23 00:00:00.000000',
      expires_at: '2026-05-31 15:00:00.000000',
    });
  });

  it('코드 사용 가능 기간은 저장된 UTC 시각과 서버 시각을 그대로 비교한다(시작 경계 포함, 만료 경계 포함)', async () => {
    const code = nextCode();
    await createCode({
      code,
      max_uses: 10,
      starts_at: '2026-06-01T00:00:00+09:00', // UTC 5/31 15:00
      expires_at: '2026-06-30T15:00:00.000Z',
    });

    useFakeNow('2026-05-31T14:59:59.000Z');
    const early = await registerSubCode(await newUserWithInfo(), code);
    expect(early.status).toBe(400);
    expect(early.body.message).toBe('Subscription code is not active');

    useFakeNow('2026-05-31T15:00:00.000Z');
    expect((await registerSubCode(await newUserWithInfo(), code)).status).toBe(
      201,
    );

    useFakeNow('2026-06-30T15:00:00.000Z');
    expect((await registerSubCode(await newUserWithInfo(), code)).status).toBe(
      201,
    );

    useFakeNow('2026-06-30T15:00:01.000Z');
    const late = await registerSubCode(await newUserWithInfo(), code);
    expect(late.status).toBe(400);
    expect(late.body.message).toBe('Subscription code is not active');
  });

  it('코드 등록: 구독 기간은 서버 시각 + benefit_days이고 DATETIME에서 밀리초가 반올림된다', async () => {
    const code = nextCode();
    await createCode({ code, benefit_days: 30 });
    const user = await newUserWithInfo();

    useFakeNow('2026-06-10T03:00:00.600Z');
    const registered = await registerSubCode(user, code);
    expect(registered.status).toBe(201);
    expect(registered.body.data.is_subscribed).toBe(true);

    const [row] = await dataSource.query(
      sql(`SELECT ${rawDateTime('`starts_at`')} AS \`starts_at\`, ${rawDateTime('`expires_at`')} AS \`expires_at\`
         FROM \`user_subscription\` WHERE \`userId\` = ?`),
      [user.id],
    );
    expect(row).toEqual({
      starts_at: '2026-06-10 03:00:01.000000',
      expires_at: '2026-07-10 03:00:01.000000',
    });
  });

  it('남은 구독이 있으면 새 구독은 기존 만료 시각부터 이어진다', async () => {
    const firstCode = nextCode();
    const secondCode = nextCode();
    await createCode({ code: firstCode, benefit_days: 30 });
    await createCode({ code: secondCode, benefit_days: 10 });
    const user = await newUserWithInfo();

    useFakeNow('2026-06-10T03:00:00.000Z');
    await registerSubCode(user, firstCode).expect(201);
    useFakeNow('2026-06-20T00:00:00.000Z');
    await registerSubCode(user, secondCode).expect(201);

    const rows = await dataSource.query(
      sql(`SELECT ${rawDateTime('`starts_at`')} AS \`starts_at\`, ${rawDateTime('`expires_at`')} AS \`expires_at\`
         FROM \`user_subscription\` WHERE \`userId\` = ? ORDER BY \`id\``),
      [user.id],
    );
    expect(rows).toEqual([
      {
        starts_at: '2026-06-10 03:00:00.000000',
        expires_at: '2026-07-10 03:00:00.000000',
      },
      {
        starts_at: '2026-07-10 03:00:00.000000',
        expires_at: '2026-07-20 03:00:00.000000',
      },
    ]);
  });

  it('만료 판정: expires_at(UTC)보다 서버 시각이 이르면 구독 중, 같거나 늦으면 만료', async () => {
    const user = await newUserWithInfo();
    const code = nextCode();
    await createCode({ code });
    const [codeRow] = await dataSource.query(
      sql('SELECT `id` FROM `subscription_code` WHERE `code` = ?'),
      [code],
    );
    // KST 7/1 00:00 = UTC 6/30 15:00에 만료
    await dataSource.query(
      sql(`INSERT INTO \`user_subscription\` (\`status\`, \`starts_at\`, \`expires_at\`, \`userId\`, \`subscriptionCodeId\`)
       VALUES ('ACTIVE', '2026-06-01 00:00:00', '2026-06-30 15:00:00', ?, ?)`),
      [user.id, codeRow.id],
    );

    useFakeNow('2026-06-30T14:59:59.000Z');
    expect((await getProfile(user)).body.data.is_subscribed).toBe(true);

    useFakeNow('2026-06-30T15:00:00.000Z');
    expect((await getProfile(user)).body.data.is_subscribed).toBe(false);
  });
});
