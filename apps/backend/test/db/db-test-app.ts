import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import * as jwt from 'jsonwebtoken';
import { DataSource } from 'typeorm';
import { AuthModule } from '../../src/auth/auth.module';
import { ChatModule } from '../../src/chat/chat.module';
import { FakeGeminiClient } from '../../src/gemini/fake-gemini.client';
import { GeminiClient } from '../../src/gemini/gemini-client';
import { HomeModule } from '../../src/home/home.module';
import { CustomHttpExceptionFilter } from '../../src/interceptors/custom-httpException-filter';
import { LoggingInterceptor } from '../../src/interceptors/logging-interceptor';
import { MenstrualModule } from '../../src/menstrual/menstrual.module';
import { ProfileModule } from '../../src/profile/profile.module';
import { FakeFileStorage } from '../../src/storage/fake-file-storage';
import { FileStorage } from '../../src/storage/file-storage';
import { buildDbTestDataSourceOptions } from './db-test-config';
import { insertReturningId, sql } from './db-test-sql';

// 실제 모듈(컨트롤러·서비스·리포지토리)을 실제 DB(MySQL 또는 PostgreSQL, DB_TEST_TYPE)에 붙여 띄운다. 외부 호출(Gemini·S3)만 Fake로 바꾼다.
// 전역 pipe·filter·interceptor는 src/main.ts와 같게 둔다(main.ts를 바꾸면 여기도 맞춘다).
// 식당 모듈은 날짜 흐름이 없어 넣지 않는다.
export async function createDbTestApp(): Promise<{
  app: INestApplication;
  dataSource: DataSource;
}> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      TypeOrmModule.forRoot(buildDbTestDataSourceOptions()),
      AuthModule,
      HomeModule,
      ChatModule,
      ProfileModule,
      MenstrualModule,
    ],
  })
    .overrideProvider(GeminiClient)
    .useValue(new FakeGeminiClient())
    .overrideProvider(FileStorage)
    .useValue(new FakeFileStorage())
    .compile();

  const app = moduleRef.createNestApplication({ logger: false });
  app.useGlobalInterceptors(new LoggingInterceptor());
  app.useGlobalFilters(new CustomHttpExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.init();

  return { app, dataSource: moduleRef.get(DataSource) };
}

export type DbTestUser = { id: number; email: string; token: string };

let userSequence = 0;

/** 사용자 행을 직접 넣고 JwtStrategy가 받는 access token을 만든다(로그인 흐름은 이 테스트 범위 밖). */
export async function createDbTestUser(
  dataSource: DataSource,
  role: 'USER' | 'ADMIN' = 'USER',
): Promise<DbTestUser> {
  userSequence += 1;
  const unique = `${process.pid}-${Date.now()}-${userSequence}`;
  const email = `db-test-${unique}@example.com`;
  const id = await insertReturningId(
    dataSource,
    'INSERT INTO `user` (`nickname`, `name`, `email`, `signWithPlatform`, `authorityRole`) VALUES (?, ?, ?, ?, ?)',
    [`nick-${unique}`, '테스트', email, 'KAKAO', role],
  );
  // 만료를 두지 않는다. 테스트가 가짜 시계(useFakeNow)로 과거·미래 시각을 써도 토큰이 거부되지 않게 한다.
  const token = jwt.sign({ id, email, role }, process.env.ACCESS_SECRET);
  return { id, email, token };
}

/**
 * Date(new Date()·Date.now())만 가짜 시각으로 바꾼다. 타이머·nextTick 등은 진짜로 둬서 DB 드라이버·HTTP가 그대로 돈다.
 * DB의 NOW()·CURRENT_TIMESTAMP는 바뀌지 않으므로, 서비스가 Node 시각을 쓰는 흐름(구독 만료, 생리주기 isEnd, 대화 세션)에만 쓴다.
 */
export function useFakeNow(iso: string): void {
  jest.useFakeTimers({
    now: new Date(iso),
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}

/** 사용자 기본 정보(user_info). 30일 분석처럼 프로필이 필요한 API용. */
export async function createDbTestUserInfo(
  dataSource: DataSource,
  userId: number,
): Promise<void> {
  await dataSource.query(
    sql(
      'INSERT INTO `user_info` (`userId`, `gender`, `birthYear`, `height`, `weight`, `activity`, `goal`, `target_weight`, `target_calories`, `target_ratio`) VALUES (?, 0, 1990, 170, 70, 1, 0, 65, 2000, ?)',
    ),
    [userId, JSON.stringify([50, 30, 20])],
  );
}

/** 공용 메뉴 한 개(weight 100g 기준 calories). 식사 기록 테스트용. */
export async function createDbTestMenu(
  dataSource: DataSource,
  name: string,
  caloriesPer100g: number,
): Promise<number> {
  return insertReturningId(
    dataSource,
    "INSERT INTO `menu` (`data_source`, `name`, `unit`, `weight`, `unit_quantity`, `calories`) VALUES (0, ?, 0, 100, '1인분', ?)",
    [name, caloriesPer100g],
  );
}

// 원시 값 helper는 두 DB용으로 db-test-sql.ts에 있다. 기존 import 경로를 위해 다시 내보낸다.
export { rawDate, rawDateTime } from './db-test-sql';
