import { ChatMealFeedbackBuilder } from './chat-meal-feedback-builder';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatRecommendationCandidateFinder } from './chat-recommendation-candidate-finder';
import { ChatRecommendationPresenter } from './chat-recommendation-presenter';
import { FakeGeminiClient } from '../gemini/fake-gemini.client';

// #67에서 ChatService에서 옮긴 묶음 07(식단 피드백 흐름)을 Fake Gemini로 검사한다.
// 기대값은 옮긴 코드의 현재 동작이다(같은 테스트를 옮기기 전 ChatService에도 돌려 같은 결과를 확인했다. PR 본문 참고).
// 서버 시각(resolveTargetDate·inferMealTimeFromClock)은 jest 가짜 시계로 고정한다(타임존 코드는 건드리지 않는다).
// 끝 네 테스트(toFeedbackMenuResponse·sumFeedbackEstimatedCalories·sumFeedbackNutrition)는 chat.service.spec.ts에서 옮겼다.

// 서버 로컬 2026-09-12 12:30 → 끼니 1(점심).
const NOW = new Date(2026, 8, 12, 12, 30, 0);

function createBuilder() {
  const gemini = new FakeGeminiClient();
  const chatGeminiCaller = new ChatGeminiCaller(gemini);
  const chatHistoryRepository = { create: jest.fn((value) => value) };
  const chatUserRecordReader = {
    getDailyNutrition: jest
      .fn()
      .mockResolvedValue({ calories: 800, carbs: 100, protein: 40, fat: 20 }),
  };
  const chatConversationMemory = {
    saveNewChatHistory: jest.fn().mockResolvedValue({}),
    toLightweightChatContext: jest.fn().mockReturnValue({ messages: [] }),
  };
  const chatGenericMenuMatcher = {
    normalizeGenericMenuCandidate: jest.fn((candidate) =>
      candidate?.food_name
        ? {
            name: candidate.food_name,
            originalName: candidate.original_name ?? null,
            brand: candidate.brand ?? null,
            category: candidate.category ?? null,
          }
        : null,
    ),
    getGeminiGenericMenuCandidateLimit: jest.fn().mockReturnValue(2),
  };
  const chatRecommendationPresenter = new ChatRecommendationPresenter(
    chatGeminiCaller,
    new ChatRecommendationCandidateFinder({} as never),
  );
  const builder = new ChatMealFeedbackBuilder(
    chatHistoryRepository as never,
    chatGeminiCaller,
    chatUserRecordReader as never,
    chatConversationMemory as never,
    chatGenericMenuMatcher as never,
    chatRecommendationPresenter,
  ) as any;

  return {
    builder,
    gemini,
    chatHistoryRepository,
    chatUserRecordReader,
    chatConversationMemory,
  };
}

const userInfo = {
  goal: 0,
  weight: 70,
  target_weight: 65,
  target_calories: 2000,
  target_ratio: [50, 30, 20],
};

const menu = (
  id: number,
  name: string,
  values: Partial<Record<string, number>>,
) => ({
  id,
  name,
  brand: null,
  category: '한식',
  unit: 0,
  weight: 300,
  unit_quantity: '1인분',
  calories: 500,
  carbs: 60,
  protein: 20,
  fat: 15,
  sugars: 5,
  sodium: 800,
  caffeine: 0,
  data_source: 0,
  ...values,
});

const matchedMenus = () => [
  { inputMenuName: '김치찌개', menu: menu(101, '김치찌개', { calories: 450 }) },
  {
    inputMenuName: '공기밥',
    menu: menu(102, '(식약처_음식) 공기밥', {
      weight: 210,
      calories: 315,
      carbs: 70,
      protein: 6,
      fat: 1,
      sodium: 5,
    }),
    estimatedQuantity: 105,
    estimatedQuantityUnit: 'g' as const,
    quantityConfidence: 0.8,
  },
];

const timingLogger = () => ({ mark: jest.fn() });

// Fake가 받은 요청의 프롬프트 문자열.
const promptOf = (gemini: FakeGeminiClient, index = 0): string =>
  (gemini.requests[index].contents[0].parts[0] as { text: string }).text;

describe('ChatMealFeedbackBuilder', () => {
  let consoleError: jest.SpyInstance;
  let consoleLog: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'nextTick',
        'setImmediate',
        'queueMicrotask',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    consoleError.mockRestore();
    consoleLog.mockRestore();
  });

  describe('buildFeedbackChatResponse', () => {
    const params = (overrides: Record<string, unknown> = {}) => ({
      user: { id: 7 },
      userInfo,
      input: '김치찌개랑 밥 반공기 먹어도 돼?',
      matchedMenus: matchedMenus(),
      introMessage: '대체 소개문',
      preparedIntroMessage: '준비된 소개문',
      introSource: 'text_feedback',
      timing: timingLogger(),
      ...overrides,
    });

    it('Gemini 점수로 응답을 만들고, 메뉴 점수가 없는 메뉴는 전체 점수를 쓰며 대화를 저장한다', async () => {
      const { builder, gemini, chatUserRecordReader, chatConversationMemory } =
        createBuilder();
      gemini.respondJson({
        score: 72.46,
        is_appropriate: true,
        menus: [{ menu_id: 101, score: 58.04, is_appropriate: false }],
      });
      const input = params();

      const response = await builder.buildFeedbackChatResponse(input);

      // 서버 로컬 자정(resolveTargetDate)으로 오늘 섭취량을 읽는다.
      expect(chatUserRecordReader.getDailyNutrition).toHaveBeenCalledWith(
        7,
        new Date(2026, 8, 12, 0, 0, 0, 0),
      );
      expect(response.chat_category).toBe('feedback');
      expect(response.intro_message).toBe('준비된 소개문');
      expect(response.feedback.score).toBe(72.5);
      expect(response.feedback.is_appropriate).toBe(true);
      expect(response.feedback.total_calories).toBe(607.5);
      expect(
        response.feedback.menus.map((item) => ({
          menu_id: item.menu_id,
          menu_name: item.menu_name,
          weight: item.weight,
          calories: item.calories,
          score: item.score,
          is_appropriate: item.is_appropriate,
        })),
      ).toEqual([
        {
          menu_id: 101,
          menu_name: '김치찌개',
          weight: 300,
          calories: 450,
          score: 58,
          is_appropriate: false,
        },
        {
          menu_id: 102,
          menu_name: '공기밥',
          weight: 105,
          calories: 157.5,
          score: 72.5,
          is_appropriate: true,
        },
      ]);
      // 소개문이 준비돼 있으면 Gemini 소개문을 부르지 않는다(점수 1회만).
      expect(gemini.requests).toHaveLength(1);
      const prompt = promptOf(gemini);
      expect(prompt).toContain('"goal":"감량"');
      expect(prompt).toContain('"target_ratio":[50,30,20]');
      expect(prompt).toContain(
        '{"calories":1200,"carbs":150,"protein":110,"fat":24.4}',
      );
      expect(prompt).toContain('"weight":405');
      expect(chatConversationMemory.saveNewChatHistory).toHaveBeenCalledWith({
        input_text: input.input,
        response_payload: response,
        user: input.user,
      });
      expect(input.timing.mark).toHaveBeenCalledWith(
        'feedback_gemini_score_completed',
        { matchedMenuCount: 2, score: 72.5 },
      );
      expect(input.timing.mark).toHaveBeenCalledWith(
        'feedback_gemini_intro_skipped_prepared_intro',
      );
    });

    it('Gemini 점수가 실패하면 규칙 점수를 쓰고, 소개문도 실패하면 대체 소개문을 쓴다', async () => {
      const { builder, gemini } = createBuilder();
      gemini.failUnavailable().failUnavailable();
      const input = params({ preparedIntroMessage: null });

      const response = await builder.buildFeedbackChatResponse(input);

      expect(response.intro_message).toBe('대체 소개문');
      expect(response.feedback.score).toBe(RULE_SCORE.total);
      expect(response.feedback.is_appropriate).toBe(RULE_SCORE.total >= 65);
      expect(response.feedback.menus.map((item) => item.score)).toEqual(
        RULE_SCORE.menus,
      );
      expect(gemini.requests).toHaveLength(2);
      expect(consoleError).toHaveBeenCalledWith(
        '[CHAT] GEMINI ERROR',
        expect.objectContaining({ context: 'feedback-score' }),
      );
      expect(input.timing.mark).toHaveBeenCalledWith(
        'feedback_gemini_score_failed',
        { matchedMenuCount: 2 },
      );
      expect(input.timing.mark).toHaveBeenCalledWith(
        'feedback_gemini_intro_completed',
      );
    });

    it('규칙 점수는 서버 시각으로 정한 끼니의 몫을 쓴다', async () => {
      jest.setSystemTime(new Date(2026, 8, 12, 21, 0, 0));
      const { builder, gemini } = createBuilder();
      gemini.respondJson({ score: null });

      const response = await builder.buildFeedbackChatResponse(params());

      expect(response.feedback.score).toBe(RULE_SCORE_AT_SNACK_TIME.total);
      expect(response.feedback.menus.map((item) => item.score)).toEqual(
        RULE_SCORE_AT_SNACK_TIME.menus,
      );
    });

    it('Gemini 점수가 숫자가 아니면 규칙 점수를 쓰고, skipHistorySave면 저장하지 않는다', async () => {
      const { builder, gemini, chatConversationMemory } = createBuilder();
      gemini.respondJson({ score: '높음', menus: [] });
      const input = params({ skipHistorySave: true });

      const response = await builder.buildFeedbackChatResponse(input);

      expect(response.feedback.score).toBe(RULE_SCORE.total);
      expect(response.feedback.menus.map((item) => item.score)).toEqual(
        RULE_SCORE.menus,
      );
      expect(chatConversationMemory.saveNewChatHistory).not.toHaveBeenCalled();
      expect(input.timing.mark).toHaveBeenCalledWith(
        'feedback_gemini_score_unavailable',
        { matchedMenuCount: 2 },
      );
    });

    it('Gemini 점수는 0~100으로 자르고 반올림하며, is_appropriate가 없으면 반올림한 점수의 65점 기준으로 정한다', async () => {
      const { builder, gemini } = createBuilder();
      gemini.respondJson({
        score: 130,
        menus: [
          { menu_id: 101, score: -5 },
          { menu_id: 'x', score: 10 },
          { menu_id: 102, score: '64.96' },
        ],
      });

      const response = await builder.buildFeedbackChatResponse(params());

      expect(response.feedback.score).toBe(100);
      expect(response.feedback.is_appropriate).toBe(true);
      expect(
        response.feedback.menus.map((item) => [
          item.score,
          item.is_appropriate,
        ]),
      ).toEqual([
        [0, false],
        // '64.96' → 65.0으로 반올림한 뒤 판정해 적합이 된다(현재 동작).
        [65, true],
      ]);
    });
  });

  describe('buildFeedbackIntroOnlyResponse', () => {
    it('소개문만 담은 피드백 응답을 저장하고 단계를 기록한다', async () => {
      const { builder, chatConversationMemory } = createBuilder();
      const timing = timingLogger();

      const response = await builder.buildFeedbackIntroOnlyResponse({
        user: { id: 7 },
        input: '이거 먹어도 돼?',
        introMessage: '메뉴를 특정하지 못했어.',
        timing,
        stage: 'feedback_completed_without_menu_candidates',
      });

      expect(response).toEqual({
        chat_category: 'feedback',
        intro_message: '메뉴를 특정하지 못했어.',
      });
      expect(chatConversationMemory.saveNewChatHistory).toHaveBeenCalledWith({
        input_text: '이거 먹어도 돼?',
        response_payload: response,
        user: { id: 7 },
      });
      expect(timing.mark).toHaveBeenCalledWith(
        'feedback_completed_without_menu_candidates',
      );
    });
  });

  describe('generateFeedbackMenuCandidatePlanWithGemini', () => {
    it('소개문을 300자로 자르고 후보를 정규화해 개수 제한까지 돌려준다', async () => {
      const { builder, gemini } = createBuilder();
      gemini.respondJson({
        intro_message: `  ${'가'.repeat(320)}  `,
        menu_candidates: [
          { food_name: '김치찌개', original_name: null, brand: null },
          { original_name: '이름 없음' },
          { food_name: '밥', original_name: '밥 반공기' },
          { food_name: '계란말이' },
        ],
      });
      const timing = timingLogger();

      const plan = await builder.generateFeedbackMenuCandidatePlanWithGemini(
        '김치찌개랑 밥 반공기 먹어도 돼?',
        { normalized_request: '김치찌개랑 밥 반공기 먹어도 돼?' },
        { goal: '감량' },
        { messages: [] },
        timing,
      );

      expect(plan.introMessage).toBe('가'.repeat(300));
      expect(plan.candidates).toEqual([
        { name: '김치찌개', originalName: null, brand: null, category: null },
        { name: '밥', originalName: '밥 반공기', brand: null, category: null },
      ]);
      expect(promptOf(gemini)).toContain(
        '사용자 입력:\n김치찌개랑 밥 반공기 먹어도 돼?',
      );
      expect(promptOf(gemini)).toContain('최근 대화 맥락:\n{"messages":[]}');
      expect(timing.mark).toHaveBeenCalledWith(
        'gemini_feedback_candidate_names_logged',
        { generatedCount: 2 },
      );
    });

    it('응답에 후보·소개문이 없으면 빈 계획을 돌려준다', async () => {
      const { builder, gemini } = createBuilder();
      gemini.respondJson({ intro_message: '   ' });

      const plan = await builder.generateFeedbackMenuCandidatePlanWithGemini(
        '아무거나',
        {},
        {},
        { messages: [] },
      );

      expect(plan).toEqual({ introMessage: null, candidates: [] });
    });

    it('Gemini가 실패하면 오류를 그대로 던진다(호출자 feedback이 잡는다)', async () => {
      const { builder, gemini } = createBuilder();
      gemini.failUnavailable();

      await expect(
        builder.generateFeedbackMenuCandidatePlanWithGemini(
          '아무거나',
          {},
          {},
          { messages: [] },
        ),
      ).rejects.toThrow();
    });
  });

  describe('buildMealFeedbackRequestContext', () => {
    it('점수 문맥을 내부 배점 없이 프롬프트 데이터로 옮긴다', () => {
      const { builder } = createBuilder();
      const prompt = builder.buildMealFeedbackRequestContext({
        selected_date: '2026-09-12',
        score: 36,
        calorie_score: {
          score: 20,
          max_score: 50,
          consumed_calories: 900,
          base_target_calories: 1200,
          exercise_burned_calories: 100,
          exercise_calories_reflected_in_target: true,
          adjusted_target_calories: 1300,
          difference_rate_percent: -30.8,
        },
        macro_balance_score: {
          score: 16,
          max_score: 50,
          total_macro_calories: 880,
          items: {
            carbs: {
              score: 10,
              max_score: 17,
              consumed_grams: 120,
              actual_ratio_percent: 54.5,
              target_ratio_percent: 50,
              difference_percent_points: 4.5,
              grade: '적정',
            },
          },
        },
        consumed_nutrition: { calories: 900 },
        recorded_meal_slots: ['아침'],
        meal_records: [{ name: '밥' }],
      });

      expect(
        prompt.startsWith('선택 날짜 식사 피드백 기능 전용 요청이야.'),
      ).toBe(true);
      expect(prompt).toContain(
        '{"selected_date":"2026-09-12","total_score":36,"calorie_intake":{"consumed_calories":900,"base_target_calories":1200,"exercise_burned_calories":100,"exercise_calories_reflected_in_target":true,"adjusted_target_calories":1300,"difference_rate_percent":-30.8},"consumed_nutrition":{"calories":900},"nutrition_balance":{"total_nutrient_calories":880,"items":{"carbs":{"consumed_grams":120,"actual_ratio_percent":54.5,"target_ratio_percent":50,"difference_percent_points":4.5,"grade":"적정"}}},"recorded_meal_slots":["아침"],"meal_records":[{"name":"밥"}]}',
      );
      expect(prompt).not.toContain('max_score');
    });
  });

  // 아래 네 테스트는 chat.service.spec.ts에서 옮겼다(기대값 그대로).
  it('applies estimated food-image quantity to the legacy card fields', () => {
    const { builder } = createBuilder();
    const menu = {
      id: 10,
      name: '(식약처_음식) 밥',
      brand: null,
      unit: 0,
      weight: 200,
      unit_quantity: '1인분',
      calories: 300,
      data_source: 0,
    };
    const score = { finalScore: 80 };

    const result = builder.toFeedbackMenuResponse('밥', menu, score, {
      inputMenuName: '밥',
      menu,
      estimatedQuantity: 100,
      estimatedQuantityUnit: 'g',
      quantityConfidence: 0.7,
    });

    expect(result.weight).toBe(100);
    expect(result.calories).toBe(150);
    expect(result.estimated_quantity).toBe(100);
    expect(result.estimated_quantity_unit).toBe('g');
    expect(result.quantity_confidence).toBe(0.7);
    expect(result.estimated_calories).toBe(150);
  });

  it('sums estimated calories for the food-image feedback total', () => {
    const { builder } = createBuilder();

    const result = builder.sumFeedbackEstimatedCalories([
      {
        calories: 300,
        estimated_calories: 150,
      },
      {
        calories: 180,
        estimated_calories: 90,
      },
      {
        calories: 50,
        estimated_calories: null,
      },
    ]);

    expect(result).toBe(290);
  });

  it('scales all feedback nutrition by the estimated food-image quantity', () => {
    const { builder } = createBuilder();
    const menu = {
      weight: 200,
      calories: 300,
      carbs: 60,
      protein: 10,
      fat: 4,
      sugars: 2,
      sodium: 400,
      caffeine: 20,
    };

    const result = builder.sumFeedbackNutrition([
      {
        inputMenuName: '밥',
        menu,
        estimatedQuantity: 100,
        estimatedQuantityUnit: 'g',
      },
    ]);

    expect(result).toEqual({
      calories: 150,
      carbs: 30,
      protein: 5,
      fat: 2,
      sugars: 1,
      sodium: 200,
      caffeine: 10,
      weight: 100,
    });
  });

  it('keeps the original feedback nutrition when no estimate is available', () => {
    const { builder } = createBuilder();
    const menu = {
      weight: 200,
      calories: 300,
      carbs: 60,
      protein: 10,
      fat: 4,
      sugars: 2,
      sodium: 400,
      caffeine: 20,
    };

    const result = builder.sumFeedbackNutrition([
      { inputMenuName: '밥', menu },
    ]);

    expect(result).toEqual({
      calories: 300,
      carbs: 60,
      protein: 10,
      fat: 4,
      sugars: 2,
      sodium: 400,
      caffeine: 20,
      weight: 200,
    });
  });
});

// 규칙 점수(scoreFeedbackCombination → scoreMenu, 끼니 1의 몫 MEAL_TIME_SHARE_MAP[1] = 0.34)의 현재 결과.
const RULE_SCORE = { total: 70.9, menus: [78.3, 53.6] };
// 같은 입력을 서버 로컬 21:00(끼니 3 간식, 몫 0.08)에 매긴 규칙 점수. 서버 시각·끼니 몫이 점수에 이어지는지 본다.
const RULE_SCORE_AT_SNACK_TIME = { total: 65.6, menus: [76.5, 55] };
