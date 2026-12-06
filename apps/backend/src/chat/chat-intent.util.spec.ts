import { ChatService } from './chat.service';

// 첫 커밋: 이동 전 ChatService 메서드로 기대값을 고정한다(#41).
const service = Object.create(ChatService.prototype) as any;

const buildFallbackIntent = (input: string) =>
  service.buildFallbackIntent(input);
const extractFallbackIncludeConditions = (input: string) =>
  service.extractFallbackIncludeConditions(input);
const extractFallbackExcludeConditions = (input: string) =>
  service.extractFallbackExcludeConditions(input);
const extractBrandKeyword = (input: string) =>
  service.extractBrandKeyword(input);
const extractCategoryKeyword = (input: string) =>
  service.extractCategoryKeyword(input);
const normalizeCategoryKeyword = (input: string | null) =>
  service.normalizeCategoryKeyword(input);
const normalizeContextAction = (value: unknown) =>
  service.normalizeContextAction(value);
const inferContextAction = (
  input: string,
  chatCategory: string,
  contextDependent: boolean,
) => service.inferContextAction(input, chatCategory, contextDependent);
const isContextDependentInput = (input: string) =>
  service.isContextDependentInput(input);
const isContextualNutritionQuestion = (input: string) =>
  service.isContextualNutritionQuestion(input);
const isContextualFoodFollowUp = (input: string) =>
  service.isContextualFoodFollowUp(input);
const hasFoodOrMealCardSignal = (input: string) =>
  service.hasFoodOrMealCardSignal(input);
const isExerciseOnlyGeneralQuestion = (input: string) =>
  service.isExerciseOnlyGeneralQuestion(input);
const shouldForceGeneralWithoutMenuCards = (
  input: string,
  classification: any,
  chatContext: any,
) =>
  service.shouldForceGeneralWithoutMenuCards(
    input,
    classification,
    chatContext,
  );
const isContextPointerText = (value: string) =>
  service.isContextPointerText(value);
const extractMenuNamesFromPreviousUserInput = (input: string | null) =>
  service.extractMenuNamesFromPreviousUserInput(input);
const getContextMenuNames = (chatContext: any) =>
  service.getContextMenuNames(chatContext);
const hasPreviousFoodContext = (chatContext: any) =>
  service.hasPreviousFoodContext(chatContext);
const applyChatContextToIntent = (
  intent: any,
  chatContext: any,
  classification: any,
) => service.applyChatContextToIntent(intent, chatContext, classification);
const applyChatContextToClassification = (
  classification: any,
  chatContext: any,
) => service.applyChatContextToClassification(classification, chatContext);
const normalizeMultiBrandSelectionIntent = (intent: any) =>
  service.normalizeMultiBrandSelectionIntent(intent);
const extractFeedbackMenuNamesFallback = (input: string, chatContext?: any) =>
  service.extractFeedbackMenuNamesFallback(input, chatContext);
const normalizeFreeTextArray = (value: unknown, fallback: string[]) =>
  service.normalizeFreeTextArray(value, fallback);
const normalizeLightweightIntentConditionGroup = (
  value: unknown,
  fallback: any,
) => service.normalizeLightweightIntentConditionGroup(value, fallback);
const emptyIntentConditionGroup = () => service.emptyIntentConditionGroup();
const emptyNutritionConstraints = () => service.emptyNutritionConstraints();

const emptyGroup = () => ({
  brands: [],
  categories: [],
  menu_names: [],
  keywords: [],
});
const emptyConstraints = () => ({
  max_calories: null,
  min_calories: null,
  min_protein: null,
  max_carbs: null,
  max_sugars: null,
  max_fat: null,
  max_sodium: null,
  caffeine_allowed: null,
});
const buildContext = (overrides: Record<string, unknown> = {}) => ({
  previous_user_input: null,
  previous_recommended_menu_names: [],
  previous_feedback_menu_names: [],
  previous_brand: null,
  previous_category_name: null,
  previous_meal_time: null,
  ...overrides,
});
const buildClassification = (overrides: Record<string, unknown> = {}) => ({
  chat_category: 'recommendation',
  menu_names: [],
  context_dependent: false,
  context_action: null,
  ...overrides,
});

describe('emptyIntentConditionGroup / emptyNutritionConstraints', () => {
  it('returns new empty objects every time', () => {
    expect(emptyIntentConditionGroup()).toEqual(emptyGroup());
    expect(emptyIntentConditionGroup()).not.toBe(emptyIntentConditionGroup());
    expect(emptyNutritionConstraints()).toEqual(emptyConstraints());
  });
});

describe('normalizeCategoryKeyword / extractCategoryKeyword / extractBrandKeyword', () => {
  it('maps aliases to a category by the first matching group', () => {
    expect(normalizeCategoryKeyword('햄버거 세트')).toBe('버거');
    expect(normalizeCategoryKeyword('면류')).toBe('라면');
    expect(normalizeCategoryKeyword('치킨 샐러드')).toBe('샐러드');
    expect(normalizeCategoryKeyword('피자')).toBeNull();
    expect(normalizeCategoryKeyword(null)).toBeNull();
    expect(extractCategoryKeyword('도시락류')).toBe('도시락');
  });

  it('never extracts a brand (brand choice is left to Gemini)', () => {
    expect(extractBrandKeyword('맥도날드 버거')).toBeNull();
  });
});

describe('buildFallbackIntent', () => {
  it('reads meal time, category, include and exclude terms from the text', () => {
    expect(buildFallbackIntent('  점심에 버거만 추천해줘, 맥도날드 빼고 ')).toEqual(
      {
        normalized_request: '점심에 버거만 추천해줘, 맥도날드 빼고',
        meal_time: 1,
        desired_brand: null,
        desired_category: '버거',
        nutrition_focus: [],
        amount_preference: null,
        keywords: [],
        include: { ...emptyGroup(), categories: ['버거'] },
        exclude: { ...emptyGroup(), menu_names: ['맥도날드'] },
        nutrition_constraints: emptyConstraints(),
      },
    );
  });

  it('checks meal words in 아침 → 점심 → 저녁 → 간식 → 야식 order', () => {
    expect(buildFallbackIntent('아침 점심 뭐 먹지').meal_time).toBe(0);
    expect(buildFallbackIntent('야식이나 간식').meal_time).toBe(3);
    expect(buildFallbackIntent('야식 추천').meal_time).toBe(4);
    expect(buildFallbackIntent('뭐 먹지').meal_time).toBeNull();
  });

  it('adds a caffeine exclude keyword', () => {
    const intent = buildFallbackIntent('카페인 없는 음료 추천');

    expect(intent.include).toEqual(emptyGroup());
    expect(intent.exclude).toEqual({ ...emptyGroup(), keywords: ['카페인'] });
    expect(intent.desired_category).toBeNull();
  });
});

describe('extractFallbackIncludeConditions / extractFallbackExcludeConditions', () => {
  it('puts category terms in categories and the rest in keywords/menu_names', () => {
    expect(extractFallbackIncludeConditions('라면 위주로, 매운것만')).toEqual({
      ...emptyGroup(),
      categories: ['라면'],
      keywords: ['매운것'],
    });
    expect(extractFallbackExcludeConditions('치킨 제외 콜라 말고')).toEqual({
      ...emptyGroup(),
      categories: ['치킨'],
      menu_names: ['콜라'],
    });
  });

  it('ignores one-letter terms', () => {
    expect(extractFallbackIncludeConditions('밥만')).toEqual(emptyGroup());
    expect(extractFallbackExcludeConditions('밥 빼고')).toEqual(emptyGroup());
  });
});

describe('normalizeContextAction / inferContextAction / isContextDependentInput', () => {
  it('accepts only the three known actions', () => {
    expect(normalizeContextAction('reuse_previous_conditions')).toBe(
      'reuse_previous_conditions',
    );
    expect(normalizeContextAction('something_else')).toBeNull();
    expect(normalizeContextAction(undefined)).toBeNull();
  });

  it('infers an action from the text only when context dependent', () => {
    expect(inferContextAction('그거 말고 다른 거', 'recommendation', false)).toBe(
      null,
    );
    expect(inferContextAction('그거 말고 다른 거', 'recommendation', true)).toBe(
      'exclude_previous_recommendations',
    );
    expect(inferContextAction('아까 거 먹어도 돼?', 'feedback', true)).toBe(
      'evaluate_previous_menus',
    );
    expect(inferContextAction('아까처럼 추천해줘', 'recommendation', true)).toBe(
      'reuse_previous_conditions',
    );
    expect(inferContextAction('그거 먹어도 돼?', 'recommendation', true)).toBe(
      null,
    );
  });

  it('detects pointer words', () => {
    expect(isContextDependentInput('그거 말고')).toBe(true);
    expect(isContextDependentInput('점심 추천')).toBe(false);
  });
});

describe('food / exercise signals', () => {
  it('detects food words', () => {
    expect(hasFoodOrMealCardSignal('김밥 괜찮아?')).toBe(true);
    expect(hasFoodOrMealCardSignal('오늘 날씨 어때')).toBe(false);
  });

  it('treats workout-only questions as exercise questions', () => {
    expect(isExerciseOnlyGeneralQuestion('스쿼트 몇 세트 해야 돼?')).toBe(true);
    expect(isExerciseOnlyGeneralQuestion('운동 후에 닭가슴살 먹어도 돼?')).toBe(
      false,
    );
  });

  it('detects nutrition and food follow-up questions', () => {
    expect(isContextualNutritionQuestion('단백질은?')).toBe(true);
    expect(isContextualNutritionQuestion('안녕')).toBe(false);
    expect(isContextualFoodFollowUp('반찬없이 밥이랑만 먹어도 돼?')).toBe(true);
    expect(isContextualFoodFollowUp('그거 어때?')).toBe(true);
    expect(isContextualFoodFollowUp('오늘 기분 좋아')).toBe(false);
  });
});

describe('shouldForceGeneralWithoutMenuCards', () => {
  const foodContext = buildContext({ previous_feedback_menu_names: ['김밥'] });

  it('forces general for exercise-only questions', () => {
    expect(
      shouldForceGeneralWithoutMenuCards(
        '스쿼트 몇 세트 해야 돼?',
        buildClassification({ chat_category: 'general' }),
        foodContext,
      ),
    ).toBe(true);
  });

  it('keeps general / follow-ups and checks food words otherwise', () => {
    expect(
      shouldForceGeneralWithoutMenuCards(
        '오늘 날씨 어때',
        buildClassification({ chat_category: 'general' }),
        buildContext(),
      ),
    ).toBe(false);
    expect(
      shouldForceGeneralWithoutMenuCards(
        '그거 어때?',
        buildClassification(),
        foodContext,
      ),
    ).toBe(false);
    expect(
      shouldForceGeneralWithoutMenuCards(
        '오늘 날씨 어때',
        buildClassification(),
        buildContext(),
      ),
    ).toBe(true);
    expect(
      shouldForceGeneralWithoutMenuCards(
        '김밥 추천',
        buildClassification(),
        buildContext(),
      ),
    ).toBe(false);
  });
});

describe('previous menu names', () => {
  it('splits the previous user input into menu names', () => {
    expect(
      extractMenuNamesFromPreviousUserInput('아까 떡볶이랑 순대 먹었어'),
    ).toEqual(['떡볶이', '순대']);
    expect(extractMenuNamesFromPreviousUserInput('그거 먹었어')).toEqual([]);
    expect(extractMenuNamesFromPreviousUserInput(null)).toEqual([]);
  });

  it('merges feedback, recommended and previous input names (max 5, deduped)', () => {
    const chatContext = buildContext({
      previous_feedback_menu_names: ['김밥'],
      previous_recommended_menu_names: ['라면', '김밥', '우동', '쫄면'],
      previous_user_input: '아까 떡볶이랑 순대 먹었어',
    });

    expect(getContextMenuNames(chatContext)).toEqual([
      '김밥',
      '라면',
      '우동',
      '쫄면',
      '떡볶이',
    ]);
    expect(hasPreviousFoodContext(chatContext)).toBe(true);
    expect(hasPreviousFoodContext(buildContext())).toBe(false);
  });

  it('recognizes pointer-only text', () => {
    expect(isContextPointerText('아까 거')).toBe(true);
    expect(isContextPointerText('그거 김밥')).toBe(false);
  });
});

describe('applyChatContextToIntent', () => {
  const chatContext = buildContext({
    previous_recommended_menu_names: ['라면'],
    previous_feedback_menu_names: ['김밥'],
    previous_brand: 'BBQ',
    previous_category_name: '치킨',
    previous_meal_time: 2,
  });

  it('copies the intent without changes when not context dependent', () => {
    const intent = buildFallbackIntent('점심 추천');
    const next = applyChatContextToIntent(
      intent,
      chatContext,
      buildClassification(),
    );

    expect(next).toEqual(intent);
    expect(next).not.toBe(intent);
    expect(next.include).not.toBe(intent.include);
  });

  it('fills empty brand/category/meal time when reusing conditions', () => {
    const intent = buildFallbackIntent('점심 추천');
    const next = applyChatContextToIntent(
      intent,
      chatContext,
      buildClassification({
        context_dependent: true,
        context_action: 'reuse_previous_conditions',
      }),
    );

    expect(next.desired_brand).toBe('BBQ');
    expect(next.desired_category).toBe('치킨');
    expect(next.meal_time).toBe(1);
    expect(
      applyChatContextToIntent(
        buildFallbackIntent('비슷한 걸로'),
        chatContext,
        buildClassification({
          context_dependent: true,
          context_action: 'reuse_previous_conditions',
        }),
      ).meal_time,
    ).toBe(2);
    expect(intent.desired_brand).toBeNull();
  });

  it('adds previous menus to exclude.menu_names when excluding', () => {
    const intent = buildFallbackIntent('콜라 말고');
    const next = applyChatContextToIntent(
      intent,
      chatContext,
      buildClassification({
        context_dependent: true,
        context_action: 'exclude_previous_recommendations',
      }),
    );

    expect(next.exclude.menu_names).toEqual(['콜라', '라면', '김밥']);
    expect(intent.exclude.menu_names).toEqual(['콜라']);
  });
});

describe('applyChatContextToClassification', () => {
  it('puts previous menus first and drops pointer words', () => {
    expect(
      applyChatContextToClassification(
        buildClassification({
          chat_category: 'feedback',
          context_action: 'evaluate_previous_menus',
          menu_names: ['그거', '콜라'],
        }),
        buildContext({ previous_feedback_menu_names: ['김밥'] }),
      ).menu_names,
    ).toEqual(['김밥', '콜라']);
  });

  it('returns the same object when nothing applies', () => {
    const recommendation = buildClassification();
    const feedbackWithoutContext = buildClassification({
      chat_category: 'feedback',
      context_action: 'evaluate_previous_menus',
      menu_names: ['그거'],
    });

    expect(
      applyChatContextToClassification(recommendation, buildContext()),
    ).toBe(recommendation);
    expect(
      applyChatContextToClassification(feedbackWithoutContext, buildContext()),
    ).toBe(feedbackWithoutContext);
  });
});

describe('normalizeMultiBrandSelectionIntent', () => {
  it('moves desired_brand into include.brands when it is one of several', () => {
    const intent = {
      ...buildFallbackIntent('버거 추천'),
      desired_brand: '맥 도날드',
      include: { ...emptyGroup(), brands: ['버거킹', '맥도날드'] },
    };

    expect(normalizeMultiBrandSelectionIntent(intent)).toEqual({
      ...intent,
      desired_brand: null,
      include: { ...intent.include, brands: ['버거킹', '맥도날드', '맥 도날드'] },
    });
  });

  it('returns the same object for one brand or an unrelated desired_brand', () => {
    const single = {
      ...buildFallbackIntent('버거 추천'),
      desired_brand: '맥도날드',
      include: { ...emptyGroup(), brands: ['맥도날드'] },
    };
    const unrelated = {
      ...single,
      include: { ...emptyGroup(), brands: ['버거킹', '롯데리아'] },
    };

    expect(normalizeMultiBrandSelectionIntent(single)).toBe(single);
    expect(normalizeMultiBrandSelectionIntent(unrelated)).toBe(unrelated);
  });
});

describe('extractFeedbackMenuNamesFallback', () => {
  it('removes feedback words and splits on 랑/하고/과/와/,', () => {
    expect(extractFeedbackMenuNamesFallback('김밥이랑 라면 먹어도 돼?')).toEqual(
      ['김밥이', '라면'],
    );
    expect(extractFeedbackMenuNamesFallback('그거 어때?')).toEqual(['그거']);
    expect(extractFeedbackMenuNamesFallback('괜찮아?', buildContext())).toEqual(
      [],
    );
  });
});

describe('normalizeFreeTextArray / normalizeLightweightIntentConditionGroup', () => {
  it('trims, drops short or non-string items and dedupes, else fallback', () => {
    expect(
      normalizeFreeTextArray(['  김밥 ', 'a', '김밥', 3, '라면'], ['x']),
    ).toEqual(['김밥', '라면']);
    expect(normalizeFreeTextArray('김밥', ['x'])).toEqual(['x']);
    expect(normalizeFreeTextArray(['a', null], ['x'])).toEqual(['x']);
  });

  it('uses the fallback group (keywords always empty)', () => {
    const fallback = {
      brands: ['BBQ'],
      categories: ['치킨'],
      menu_names: ['콜라'],
      keywords: ['카페인'],
    };

    expect(normalizeLightweightIntentConditionGroup(null, fallback)).toEqual({
      ...fallback,
      keywords: [],
    });
    expect(
      normalizeLightweightIntentConditionGroup(
        {
          brands: ['교촌'],
          categories: ['햄버거', '버거류', 'x', '피자'],
          menu_names: 'not array',
        },
        fallback,
      ),
    ).toEqual({
      brands: ['교촌'],
      categories: ['버거', '피자'],
      menu_names: ['콜라'],
      keywords: [],
    });
  });
});
