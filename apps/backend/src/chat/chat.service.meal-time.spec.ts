import type { UserInfoEntity } from '../auth/entity/user/userInfo.entity';
import type { MenuEntity } from '../home/entity/menu.entity';
import { ChatService } from './chat.service';
import { ChatConversationMemory } from './chat-conversation-memory';

// #51 회귀 테스트: Gemini 의도 분석의 meal_time이 0~4 정수가 아니면 잘못된 값으로 보고
// 입력 문장의 끼니 단어 → 서버 시각(inferMealTimeFromClock) 순으로 대체한다.
// 고치기 전에는 1.5 같은 값이 검사를 통과해 mealTimeShareMap[1.5]가 undefined가 되고
// 모든 메뉴 점수가 NaN이 됐다.
// 범위: analyzeChatWithGemini의 정규화와, 그 결과로 매긴 점수까지 본다. recommend() 전체는
// 부르지 않고 끼니 결정(`meal_time ?? inferMealTimeFromClock`)을 analyzeAndRank에서 같은 순서로
// 다시 쓴다. recommend()가 끼니를 정하는 방식이 바뀌면 analyzeAndRank도 맞춘다.

const SERVER_CLOCK_MEAL_TIME = 1;

const createService = (geminiIntent: Record<string, unknown>): any => {
  const chatGeminiCaller = {
    callGeminiJson: jest.fn().mockResolvedValue({
      chat_category: 'recommendation',
      menu_names: [],
      context_dependent: false,
      context_action: null,
      intent: geminiIntent,
    }),
  };
  const service = new ChatService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    chatGeminiCaller as never,
    {} as never,
    {} as never,
    // 의도 분석 프롬프트가 toLightweightChatContext(대화 기억 provider)를 거친다.
    new ChatConversationMemory(
      {} as never,
      {} as never,
      {} as never,
      chatGeminiCaller as never,
      {} as never,
    ),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    // 추천 소개문·최종 선택 provider(#61). 이 spec은 쓰지 않는다.
    {} as never,
    // 식단 피드백 흐름 provider(#67). 이 spec은 쓰지 않는다.
    {} as never,
  ) as any;
  // 서버 시각에 따라 결과가 달라지지 않게 고정한다(타임존 코드는 건드리지 않는다).
  jest
    .spyOn(service, 'inferMealTimeFromClock')
    .mockReturnValue(SERVER_CLOCK_MEAL_TIME);
  return service;
};

const emptyChatContext = () => ({
  messages: [],
  previous_user_input: null,
  previous_category: null,
  previous_recommended_menu_names: [],
  previous_feedback_menu_names: [],
  previous_brand: null,
  previous_category_name: null,
  previous_meal_time: null,
  session_summaries: [],
  long_term_profile_traits: [],
  recent_meal_records_3_days: [],
  recent_workout_records_3_days: [],
  recent_weight_records_7_days: [],
  recent_step_records_7_days: [],
  recent_water_intake_records_3_days: [],
  record_context_days: {},
});

const userInfo = {
  goal: 0,
  target_calories: 2000,
  target_ratio: [50, 25, 25],
} as unknown as UserInfoEntity;

const menuOf = (fields: Partial<Record<keyof MenuEntity, unknown>>) =>
  fields as unknown as MenuEntity;

const MENUS = [
  menuOf({
    id: 1,
    name: '닭가슴살 샐러드',
    calories: 350,
    carbs: 20,
    protein: 35,
    fat: 10,
    sugars: 4,
    weight: 300,
  }),
  menuOf({
    id: 2,
    name: '크림 파스타',
    calories: 850,
    carbs: 90,
    protein: 20,
    fat: 40,
    sugars: 12,
    weight: 400,
  }),
  menuOf({
    id: 3,
    name: '김밥',
    calories: 480,
    carbs: 75,
    protein: 12,
    fat: 12,
    sugars: 6,
    weight: 250,
  }),
];

// recommend()의 일반 추천 경로와 같은 순서로 끼니를 정하고 점수를 매긴다.
const analyzeAndRank = async (
  service: any,
  input: string,
): Promise<{
  mealTime: number | null;
  ranked: Array<{ id: number; score: number }>;
}> => {
  const analysis = await service.analyzeChatWithGemini(
    input,
    userInfo,
    emptyChatContext(),
  );
  const mealTime =
    analysis.intent.meal_time ?? service.inferMealTimeFromClock(new Date());
  const basis = service.buildRecommendationBasis(
    userInfo,
    { calories: 600, carbs: 80, protein: 30, fat: 20 },
    mealTime,
    analysis.intent.amount_preference,
  );
  const ranked = MENUS.map((menu) => ({
    id: menu.id,
    score: service.scoreMenu(menu, analysis.intent, userInfo, basis)
      .finalScore as number,
  })).sort((a, b) => b.score - a.score);
  return { mealTime: analysis.intent.meal_time, ranked };
};

describe('ChatService analyzeChatWithGemini meal_time (#51)', () => {
  it.each<{ mealTime: unknown; kind: string }>([
    { mealTime: 1.5, kind: 'non-integer' },
    { mealTime: 3.9, kind: 'non-integer near the top' },
    { mealTime: '1', kind: 'numeric string' },
    { mealTime: -1, kind: 'negative' },
    { mealTime: 5, kind: 'above the range' },
    { mealTime: NaN, kind: 'NaN' },
    { mealTime: Infinity, kind: 'Infinity' },
  ])(
    'treats meal_time $mealTime ($kind) as invalid and falls back to the server clock',
    async ({ mealTime }) => {
      const service = createService({ meal_time: mealTime });

      const { mealTime: parsed, ranked } = await analyzeAndRank(
        service,
        '메뉴 추천해줘',
      );

      expect(parsed).toBeNull();
      ranked.forEach(({ score }) => expect(Number.isFinite(score)).toBe(true));
      // 서버 시각 끼니(1, 점심)로 정한 순위와 같다.
      const clockService = createService({ meal_time: null });
      const { ranked: clockRanked } = await analyzeAndRank(
        clockService,
        '메뉴 추천해줘',
      );
      expect(ranked).toEqual(clockRanked);
    },
  );

  it('falls back to the meal word in the input before the server clock', async () => {
    const service = createService({ meal_time: 1.5 });

    const { mealTime, ranked } = await analyzeAndRank(
      service,
      '저녁 메뉴 추천해줘',
    );

    expect(mealTime).toBe(2);
    ranked.forEach(({ score }) => expect(Number.isFinite(score)).toBe(true));
  });

  it('keeps an integer meal_time from 0 to 4 as is', async () => {
    for (const value of [0, 1, 2, 3, 4]) {
      const service = createService({ meal_time: value });

      const { mealTime, ranked } = await analyzeAndRank(
        service,
        '메뉴 추천해줘',
      );

      expect(mealTime).toBe(value);
      ranked.forEach(({ score }) => expect(Number.isFinite(score)).toBe(true));
    }
  });

  // 특정 순위는 점수 가중치가 정하므로 고정하지 않는다(가중치 검증은 chat-recommendation-score.util.spec).
  it('gives distinct finite scores so the ranking is decided', async () => {
    const service = createService({ meal_time: 1.5 });

    const { ranked } = await analyzeAndRank(service, '메뉴 추천해줘');

    ranked.forEach(({ score }) => expect(Number.isFinite(score)).toBe(true));
    expect(new Set(ranked.map(({ score }) => score)).size).toBe(MENUS.length);
  });
});
