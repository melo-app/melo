import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { ChatConversationMemory } from '../../src/chat/chat-conversation-memory';
import {
  createDbTestApp,
  createDbTestUser,
  DbTestUser,
  rawDateTime,
  useFakeNow,
} from './db-test-app';
import { insertReturningId, sql } from './db-test-sql';

// 대화 기록의 날짜를 고정한다.
// - chat_history.createdAt(DATETIME(6), DB 기본값 CURRENT_TIMESTAMP(6)) → GET /chat/history의 createdAt(ISO, 밀리초까지).
// - 대화 세션(chat_conversation_session.startedAt·lastMessageAt·closedAt: DATETIME, 소수 초 없음): 기록 간 공백이 3시간 이상이면
//   새 세션, 마지막 메시지 후 서버 시각으로 3시간이 지나면 닫는다(ChatConversationMemory.reconcileConversationSessions).
// - 세션 요약 보관 기간: closedAt >= 서버 시각 - 5일인 COMPLETED 요약만 문맥에 넣는다. 시각은 KST 문자열로 바꿔 프롬프트에 넣는다.
// 문맥은 API 응답이 아니라 Gemini 프롬프트 입력이라 provider(ChatConversationMemory)를 직접 부른다.
describe('대화 기록 날짜(chat/history, 대화 세션·요약 보관 기간)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let memory: ChatConversationMemory;

  beforeAll(async () => {
    ({ app, dataSource } = await createDbTestApp());
    memory = app.get(ChatConversationMemory);
    // 백그라운드 요약·압축(Gemini 호출)은 이 테스트 대상이 아니고, 테스트가 끝난 뒤 DB를 건드리지 않게 막는다.
    jest
      .spyOn(
        memory as unknown as { queueConversationMemoryMaintenance: () => void },
        'queueConversationMemoryMaintenance',
      )
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(async () => {
    await app?.close();
  });

  const insertHistory = async (
    user: DbTestUser,
    createdAt: string,
    inputText: string,
  ): Promise<number> => {
    return insertReturningId(
      dataSource,
      'INSERT INTO `chat_history` (`input_text`, `response_payload`, `createdAt`, `userId`) VALUES (?, ?, ?, ?)',
      [
        inputText,
        JSON.stringify({ chat_category: 'general', general_answer: '답변' }),
        createdAt,
        user.id,
      ],
    );
  };

  const selectSessions = (user: DbTestUser) =>
    dataSource.query(
      sql(`SELECT ${rawDateTime('`startedAt`')} AS \`startedAt\`, ${rawDateTime('`lastMessageAt`')} AS \`lastMessageAt\`,
              ${rawDateTime('`closedAt`')} AS \`closedAt\`, \`messageCount\`
         FROM \`chat_conversation_session\` WHERE \`userId\` = ? ORDER BY \`id\``),
      [user.id],
    );

  it('GET /chat/history: DATETIME(6) 원시 값을 UTC로 읽어 밀리초까지 ISO로 응답한다', async () => {
    const user = await createDbTestUser(dataSource);
    await insertHistory(user, '2026-12-01 10:00:00.123456', '첫 질문');
    await insertHistory(user, '2026-12-01 23:30:00.000000', '둘째 질문');

    const res = await request(app.getHttpServer())
      .get('/chat/history')
      .set('Authorization', `Bearer ${user.token}`)
      .expect(200);

    expect(
      res.body.data.chat_list.map((item) => [item.input_text, item.createdAt]),
    ).toEqual([
      ['둘째 질문', '2026-12-01T23:30:00.000Z'],
      ['첫 질문', '2026-12-01T10:00:00.123Z'],
    ]);
  });

  it('DB 기본값으로 저장한 createdAt은 세션 시간대(UTC) 기준이다', async () => {
    const user = await createDbTestUser(dataSource);
    const before = Date.now();
    await dataSource.query(
      sql(
        'INSERT INTO `chat_history` (`input_text`, `response_payload`, `userId`) VALUES (?, ?, ?)',
      ),
      ['기본값', JSON.stringify({ chat_category: 'general' }), user.id],
    );
    const after = Date.now();

    const [row] = await dataSource.query(
      sql(
        `SELECT ${rawDateTime('`createdAt`')} AS \`createdAt\` FROM \`chat_history\` WHERE \`userId\` = ?`,
      ),
      [user.id],
    );
    const storedMs = Date.parse(`${row.createdAt.replace(' ', 'T')}Z`);
    expect(storedMs).toBeGreaterThanOrEqual(before - 2000);
    expect(storedMs).toBeLessThanOrEqual(after + 2000);
  });

  it('세션: 3시간 이상 공백이면 새 세션, 소수 초는 반올림되어 저장되고 문맥 시각은 KST 문자열이다', async () => {
    const user = await createDbTestUser(dataSource);
    await insertHistory(user, '2026-12-01 10:00:00.700000', 'a');
    // 직전과 2:59:59 차이 → 같은 세션
    await insertHistory(user, '2026-12-01 12:59:59.700000', 'b');
    // 직전과 정확히 3시간 → 새 세션
    await insertHistory(user, '2026-12-01 15:59:59.700000', 'c');

    useFakeNow('2026-12-01T16:00:00.000Z');
    const context = await memory.getRecentChatContext(user.id);

    expect(await selectSessions(user)).toEqual([
      {
        startedAt: '2026-12-01 10:00:01.000000',
        lastMessageAt: '2026-12-01 13:00:00.000000',
        closedAt: '2026-12-01 13:00:00.000000',
        messageCount: 2,
      },
      {
        startedAt: '2026-12-01 16:00:00.000000',
        lastMessageAt: '2026-12-01 16:00:00.000000',
        closedAt: null,
        messageCount: 1,
      },
    ]);
    // 활성 세션의 메시지만 문맥에 들어가고, 시각은 chat_history.createdAt을 KST로 바꾼 값(초 단위 버림)이다.
    expect(
      context.messages.map((message) => [
        message.user_input,
        message.created_at,
      ]),
    ).toEqual([['c', '2026-12-02T00:59:59+09:00']]);
  });

  it('세션 닫기: 마지막 메시지(저장된 lastMessageAt) 후 서버 시각으로 3시간이 지나면 닫는다', async () => {
    const user = await createDbTestUser(dataSource);
    await insertHistory(user, '2026-12-03 09:00:00.000000', 'a');

    useFakeNow('2026-12-03T11:59:59.000Z');
    await memory.getRecentChatContext(user.id);
    expect((await selectSessions(user))[0].closedAt).toBeNull();

    useFakeNow('2026-12-03T12:00:00.000Z');
    await memory.getRecentChatContext(user.id);
    expect((await selectSessions(user))[0].closedAt).toBe(
      '2026-12-03 09:00:00.000000',
    );
  });

  it('요약 보관 기간: closedAt이 서버 시각 기준 5일 이내(경계 포함)인 요약만 문맥에 넣는다', async () => {
    const user = await createDbTestUser(dataSource);
    const firstId = await insertHistory(user, '2026-12-01 05:00:00', 'a');
    await dataSource.query(
      sql(`INSERT INTO \`chat_conversation_session\`
         (\`userId\`, \`firstHistoryId\`, \`lastHistoryId\`, \`startedAt\`, \`lastMessageAt\`, \`closedAt\`, \`messageCount\`, \`summary\`, \`summaryStatus\`)
       VALUES (?, ?, ?, '2026-12-01 05:00:00', '2026-12-01 05:00:00', '2026-12-01 05:00:00', 1, '요약', 'COMPLETED')`),
      [user.id, firstId, firstId],
    );

    useFakeNow('2026-12-06T05:00:00.000Z');
    const included = await memory.getRecentChatContext(user.id);
    expect(included.session_summaries).toEqual([
      {
        started_at: '2026-12-01T14:00:00+09:00',
        ended_at: '2026-12-01T14:00:00+09:00',
        summary: '요약',
      },
    ]);

    useFakeNow('2026-12-06T05:00:01.000Z');
    const excluded = await memory.getRecentChatContext(user.id);
    expect(excluded.session_summaries).toEqual([]);
  });
});
