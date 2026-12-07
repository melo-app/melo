import { IsNull } from 'typeorm';
import { ChatConversationMemory } from './chat-conversation-memory';
import { ChatHistoryEntity } from './entity/chat-history.entity';

// 앞의 5건은 ChatService를 대상으로 대화 기억 메서드를 직접 검사하던 테스트를 provider로 옮긴 것이다(#49). 입력·기대값은 그대로다.
// - chat.service.spec.ts: 장기 성향 출처 검사, 요약용 대화 변환 2건, 경량 문맥 변환
// - chat.service.data-bugs.spec.ts: 열린 세션을 IS NULL로 찾기
// 마지막 2건('keeps one idle timer per user ...', 'runs conversation memory maintenance once per user ...')은
// ChatService에서 옮긴 타이머·Set 상태가 provider에서도 같은 규칙으로 동작하는지 보려고 새로 더했다.
// 저장소는 테스트마다 필요한 메서드만 가진 객체를 필드에 넣는다(DB 없음).
const createMemory = (): any =>
  new ChatConversationMemory(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

const flushPromises = async (): Promise<void> => {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
};

describe('ChatConversationMemory', () => {
  it('ignores legacy long-term traits without explicit user provenance', () => {
    const memory = createMemory();

    expect(
      memory.normalizeVerifiedProfileTraits(
        '건더기 위주로 먹고 저칼로리 식이섬유 식품을 목표로 함',
      ),
    ).toBeNull();
    expect(
      memory.normalizeVerifiedProfileTraits(
        '사용자 직접 진술: 매운 음식을 선호하지 않음',
      ),
    ).toBe('사용자 직접 진술: 매운 음식을 선호하지 않음');
  });

  it('does not treat recommendation cards as confirmed consumption', () => {
    const memory = createMemory();
    const history = {
      input_text: '저녁 추천해줘',
      response_payload: {
        chat_category: 'recommendation',
        recommendations: [{ menu_id: 1, menu_name: '(식약처_음식)비빔밥' }],
      },
      meal_record: null,
    } as unknown as ChatHistoryEntity;

    const item = memory.toConversationSummaryTranscriptItem(history);

    expect(item.suggested_menu_names_not_consumed).toEqual(['비빔밥']);
    expect(item.confirmed_meal_record).toBeNull();
  });

  it('includes only an explicit meal record as confirmed consumption', () => {
    const memory = createMemory();
    const history = {
      input_text: '이걸로 기록할게',
      response_payload: {
        chat_category: 'feedback',
        feedback: {
          menus: [{ menu_id: 7, menu_name: '(식약처_음식)닭가슴살' }],
        },
      },
      meal_record: {
        time: 2,
        menu_ids: [7],
        menu_quantities: [120],
        menu_input_modes: [0],
      },
    } as unknown as ChatHistoryEntity;

    const item = memory.toConversationSummaryTranscriptItem(history);

    expect(item.confirmed_meal_record).toEqual({
      time: 2,
      menus: [
        {
          menu_id: 7,
          menu_name: '닭가슴살',
          quantity_g: 120,
        },
      ],
    });
  });

  it('injects session summaries and long-term traits into Gemini context', () => {
    const memory = createMemory();
    const lightweightContext = memory.toLightweightChatContext({
      messages: [],
      session_summaries: [
        {
          started_at: '2026-08-20T00:00:00.000Z',
          ended_at: '2026-08-20T01:00:00.000Z',
          summary: '사용자는 매운 음식을 피했어.',
        },
      ],
      long_term_profile_traits: '반복적으로 매운 음식을 선호하지 않았어.',
      recent_meal_records_3_days: [],
      recent_workout_records_3_days: [],
      recent_weight_records_7_days: [],
      recent_step_records_7_days: [],
      recent_water_intake_records_3_days: [],
      previous_user_input: null,
      previous_category: null,
      previous_recommended_menu_names: [],
      previous_feedback_menu_names: [],
      previous_brand: null,
      previous_category_name: null,
      previous_meal_time: null,
    });

    expect(lightweightContext.session_summaries).toHaveLength(1);
    expect(lightweightContext.long_term_profile_traits).toContain('매운 음식');
    expect(lightweightContext.recent_meal_records_3_days).toEqual([]);
    expect(lightweightContext.recent_workout_records_3_days).toEqual([]);
    expect(lightweightContext.recent_weight_records_7_days).toEqual([]);
    expect(lightweightContext.recent_step_records_7_days).toEqual([]);
    expect(lightweightContext.recent_water_intake_records_3_days).toEqual([]);
    expect(lightweightContext.consumption_interpretation).toContain(
      '실제 섭취가 아니다',
    );
  });

  it('looks up the open conversation session with IS NULL', async () => {
    const memory = Object.create(ChatConversationMemory.prototype) as any;
    const stop = new Error('stop after session lookup');
    memory.reconcileConversationSessions = jest
      .fn()
      .mockResolvedValue(undefined);
    memory.conversationSessionRepository = {
      findOne: jest.fn().mockRejectedValue(stop),
    };

    await expect(memory.getRecentChatContext(3)).rejects.toBe(stop);

    expect(memory.conversationSessionRepository.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 3, closedAt: IsNull() },
      }),
    );
  });

  describe('timer and in-flight state', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('keeps one idle timer per user and reconciles then queues maintenance when it fires', async () => {
      jest.useFakeTimers();
      const memory = createMemory();
      memory.chatHistoryRepository = {
        save: jest.fn(async (history) => ({
          ...history,
          user: { id: 5 },
          createdAt: new Date(),
        })),
      };
      const reconcile = jest
        .spyOn(memory, 'reconcileConversationSessions')
        .mockResolvedValue(undefined);
      const queue = jest
        .spyOn(memory, 'queueConversationMemoryMaintenance')
        .mockImplementation(() => undefined);

      await memory.saveNewChatHistory({ input_text: '첫 질문' });
      await flushPromises();
      await memory.saveNewChatHistory({ input_text: '두 번째 질문' });
      await flushPromises();

      // 저장할 때마다 세션을 맞추고, 같은 사용자의 앞 타이머는 지우고 새로 건다.
      expect(reconcile).toHaveBeenCalledTimes(2);
      expect(memory.conversationSessionIdleTimers.size).toBe(1);
      expect(jest.getTimerCount()).toBe(1);
      expect(queue).not.toHaveBeenCalled();

      // 마지막 메시지 뒤 3시간(CHAT_SESSION_IDLE_MS)이 지나면 타이머가 풀리고 세션을 닫은 뒤 요약을 예약한다.
      jest.advanceTimersByTime(3 * 60 * 60 * 1000);
      await flushPromises();

      expect(memory.conversationSessionIdleTimers.size).toBe(0);
      expect(reconcile).toHaveBeenCalledTimes(3);
      expect(queue).toHaveBeenCalledWith(5);
    });

    it('runs conversation memory maintenance once per user at a time', async () => {
      const memory = createMemory();
      let finishRun: () => void = () => undefined;
      const run = jest
        .spyOn(memory, 'runConversationMemoryMaintenance')
        .mockImplementation(
          () =>
            new Promise<void>((resolve) => {
              finishRun = resolve;
            }),
        );

      memory.queueConversationMemoryMaintenance(5);
      memory.queueConversationMemoryMaintenance(5);

      expect(run).toHaveBeenCalledTimes(1);
      expect(memory.conversationMemoryMaintenanceUsers.has(5)).toBe(true);

      finishRun();
      await flushPromises();

      expect(memory.conversationMemoryMaintenanceUsers.has(5)).toBe(false);
      memory.queueConversationMemoryMaintenance(5);
      expect(run).toHaveBeenCalledTimes(2);

      // 세 번째 작업도 끝내 Set을 비우고 끝난다(끝나지 않은 Promise를 남기지 않게).
      finishRun();
      await flushPromises();
      expect(memory.conversationMemoryMaintenanceUsers.size).toBe(0);
    });
  });
});
