import { ServiceUnavailableException } from '@nestjs/common';
import { ChatRestaurantMenuRanker } from './chat-restaurant-menu-ranker';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatConversationMemory } from './chat-conversation-memory';
import { FakeGeminiClient } from '../gemini/fake-gemini.client';

// #68에서 ChatService에서 옮긴 묶음 06(식당 메뉴 추천 순위)을 Fake Gemini로 검사한다.
// 앞의 세 테스트는 chat-external-clients.spec.ts("ChatService restaurant menu rankings")에서 기대값 그대로 옮겼다.
// 같은 spec을 옮기기 전 ChatService(main a32f16d)에도 돌려 같은 결과를 확인했다(PR 본문 참고).
function createRanker() {
  const gemini = new FakeGeminiClient();
  const ranker = Object.create(ChatRestaurantMenuRanker.prototype) as any;
  ranker.chatGeminiCaller = new ChatGeminiCaller(gemini);
  return { ranker, gemini };
}

function createConversationMemory() {
  return new ChatConversationMemory(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
}

describe('ChatRestaurantMenuRanker', () => {
  const userContext = {
    user_profile: { goal: '감량' },
    long_term_profile_traits: null,
    recent_meal_records_3_days: [],
  };
  const menus = [1, 2, 3].map((id) => ({
    menu_id: id,
    menu_name: `메뉴 ${id}`,
    menu_category: '버거',
    calories: 100 * id,
    carbs: null,
    sugars: null,
    dietary_fiber: null,
    protein: null,
    fat: null,
    saturated_fat: null,
    sodium: null,
    unit: 0,
    weight: 200,
    unit_quantity: '1개',
  }));

  it('ranks all three filters in one deterministic Gemini call', async () => {
    const { ranker, gemini } = createRanker();
    gemini.respondJson({
      balanced: [2, 2, 99, '3'],
      low_calorie: [1, 2],
      protein: 'invalid',
    });

    await expect(
      ranker.rankRestaurantMenusByFilter({
        restaurantName: '테스트 버거',
        restaurantCategory: '버거',
        userContext,
        menus,
      }),
    ).resolves.toEqual({ 균형: [2, 3], 저칼로리: [1, 2], 단백질: [] });

    expect(gemini.requests).toHaveLength(1);
    expect(gemini.requests[0].generationConfig.temperature).toBe(0);
    const [part] = gemini.requests[0].contents[0].parts;
    const prompt = 'text' in part ? part.text : '';
    expect(prompt).toContain('"goal":"감량"');
    expect(prompt).not.toContain('recent_messages');
    // 소스·토핑 단독 금지는 저칼로리만이 아니라 세 기준 공통 규칙이다(#43).
    const rulesStart = prompt.indexOf('규칙:');
    const rulesEnd = prompt.indexOf('식당:');
    expect(rulesStart).toBeGreaterThanOrEqual(0);
    expect(rulesEnd).toBeGreaterThan(rulesStart);
    const rules = prompt.slice(rulesStart, rulesEnd);
    expect(rules).toContain('세 기준 모두 한 끼로 주문할 메뉴만 골라');
    expect(rules).toContain('소스·시즈닝·토핑·재료만 따로 고르지 마');
  });

  it('sorts meal record menus so the recommendation cache key stays stable', async () => {
    const ranker = Object.create(ChatRestaurantMenuRanker.prototype) as any;
    ranker.chatUserRecordReader = {
      getRequiredUserInfo: jest.fn().mockResolvedValue({ goal: 0 }),
      getRecentMealRecordContext: jest.fn().mockResolvedValue([
        {
          date: '2026-11-01',
          menus: [{ name: '현미밥' }, { name: '닭가슴살' }],
        },
      ]),
    };
    ranker.chatUserMemoryRepository = {
      findOneBy: jest.fn().mockResolvedValue(null),
    };
    // 장기 성향 출처 검사(normalizeVerifiedProfileTraits)는 대화 기억 provider에 있다(#49).
    ranker.chatConversationMemory = createConversationMemory();

    const context = await ranker.getRestaurantRecommendationUserContext(7);

    expect(context.recent_meal_records_3_days[0].menus).toEqual([
      { name: '닭가슴살' },
      { name: '현미밥' },
    ]);
  });

  it('propagates Gemini failures so the caller can fall back', async () => {
    const { ranker, gemini } = createRanker();
    gemini.failUnavailable();

    await expect(
      ranker.rankRestaurantMenusByFilter({
        restaurantName: '테스트 버거',
        restaurantCategory: '버거',
        userContext,
        menus,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  // #68에서 위임 this.goalToLabel·this.normalizeTargetRatio를 같은 util 직접 호출로 바꿨으므로 프로필 변환을 손계산 값으로 검사한다.
  it('builds the user profile with the goal label, normalized ratio and verified traits', async () => {
    const ranker = Object.create(ChatRestaurantMenuRanker.prototype) as any;
    const getRecentMealRecordContext = jest.fn().mockResolvedValue([]);
    ranker.chatUserRecordReader = {
      getRequiredUserInfo: jest.fn().mockResolvedValue({
        gender: 0,
        birthYear: 1990,
        height: 175,
        weight: 80,
        activity: 2,
        goal: 2,
        target_weight: 85,
        target_calories: 2600,
        target_ratio: [3, 1, 1],
        diet_management_status: 1,
        persona_type: 'A',
        eating_out_freq_weekly: 3,
        job_type: 'office',
        lunch_location: 'company',
        // 아래 필드는 식당 추천 입력에 넣지 않는다.
        email: 'not-included@example.com',
      }),
      getRecentMealRecordContext,
    };
    const findOneBy = jest.fn().mockResolvedValue({
      profileTraits: '사용자 직접 진술: 매운 음식을 못 먹는다',
    });
    ranker.chatUserMemoryRepository = { findOneBy };
    ranker.chatConversationMemory = createConversationMemory();

    const context = await ranker.getRestaurantRecommendationUserContext(7);

    // goal 2 → '증량'(0 감량, 2 증량, 그 밖 유지)
    // target_ratio [3,1,1] → 합 5 → 3/5·1/5·1/5 × 100 = [60, 20, 20]
    expect(context).toEqual({
      user_profile: {
        gender: 0,
        birth_year: 1990,
        height: 175,
        weight: 80,
        activity: 2,
        goal: '증량',
        target_weight: 85,
        target_calories: 2600,
        target_ratio: [60, 20, 20],
        diet_management_status: 1,
        persona_type: 'A',
        eating_out_freq_weekly: 3,
        job_type: 'office',
        lunch_location: 'company',
      },
      long_term_profile_traits: '사용자 직접 진술: 매운 음식을 못 먹는다',
      recent_meal_records_3_days: [],
    });
    // 최근 기록은 채팅과 같은 3일(CHAT_RECORD_CONTEXT_DAYS), 장기 기억은 사용자 ID로 읽는다.
    expect(getRecentMealRecordContext).toHaveBeenCalledWith(7, 3);
    expect(findOneBy).toHaveBeenCalledWith({ userId: 7 });
  });

  it('drops long-term traits that are not user statements and falls back to the default ratio', async () => {
    const ranker = Object.create(ChatRestaurantMenuRanker.prototype) as any;
    ranker.chatUserRecordReader = {
      getRequiredUserInfo: jest
        .fn()
        .mockResolvedValue({ goal: 1, target_ratio: [0, 0, 0] }),
      getRecentMealRecordContext: jest.fn().mockResolvedValue([]),
    };
    ranker.chatUserMemoryRepository = {
      findOneBy: jest
        .fn()
        .mockResolvedValue({ profileTraits: '모델 추정: 단백질을 좋아함' }),
    };
    ranker.chatConversationMemory = createConversationMemory();

    const context = await ranker.getRestaurantRecommendationUserContext(7);

    // goal 1 → '유지'. 비율 합이 0이면 기본 [50, 25, 25].
    // "사용자 직접 진술:"이 없는 장기 특성은 null(#49 normalizeVerifiedProfileTraits).
    expect(context.user_profile.goal).toBe('유지');
    expect(context.user_profile.target_ratio).toEqual([50, 25, 25]);
    expect(context.long_term_profile_traits).toBeNull();
  });
});
