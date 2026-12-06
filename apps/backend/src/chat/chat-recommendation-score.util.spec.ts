import { ChatService } from './chat.service';

// 첫 커밋: 이동 전 ChatService 메서드로 기대값을 고정한다(#41).
const service = Object.create(ChatService.prototype) as any;
const MEAL_TIME_SHARE_MAP = [0.24, 0.34, 0.28, 0.08, 0.06];
service.mealTimeShareMap = MEAL_TIME_SHARE_MAP;

const normalizeTargetRatio = (targetRatio: any) =>
  service.normalizeTargetRatio(targetRatio);
const getEffectiveCarbs = (menu: any) => service.getEffectiveCarbs(menu);
const getEffectiveFat = (menu: any) => service.getEffectiveFat(menu);
const clampScore = (value: number) => service.clampScore(value);
const getMacroRatioFromMenu = (menu: any, fallbackRatio: number[]) =>
  service.getMacroRatioFromMenu(menu, fallbackRatio);
const getRemainingMacroRatio = (remaining: any, fallbackRatio: number[]) =>
  service.getRemainingMacroRatio(remaining, fallbackRatio);
const calculateMacroOveragePenalty = (
  menuMacros: any,
  macroOverages: any,
  targetMacroGrams: any,
) =>
  service.calculateMacroOveragePenalty(
    menuMacros,
    macroOverages,
    targetMacroGrams,
  );
const calculateIntentScore = (menu: any, intent: any) =>
  service.calculateIntentScore(menu, intent);
const buildLocalReason = (menu: any, scores: any) =>
  service.buildLocalReason(menu, scores);
const formatAmount = (menu: any) => service.formatAmount(menu);
const buildRecommendationBasis = (
  userInfo: any,
  dailyNutrition: any,
  mealTime: number,
  amountPreference: any,
  _mealTimeShareMap: number[],
) =>
  service.buildRecommendationBasis(
    userInfo,
    dailyNutrition,
    mealTime,
    amountPreference,
  );
const scoreMenu = (menu: any, intent: any, userInfo: any, basis: any) =>
  service.scoreMenu(menu, intent, userInfo, basis);

const emptyGroup = () => ({
  brands: [],
  categories: [],
  menu_names: [],
  keywords: [],
});
const buildIntent = (overrides: Record<string, unknown> = {}) => ({
  normalized_request: '',
  meal_time: null,
  desired_brand: null,
  desired_category: null,
  nutrition_focus: [],
  amount_preference: null,
  keywords: [],
  include: emptyGroup(),
  exclude: emptyGroup(),
  nutrition_constraints: {},
  ...overrides,
});

describe('normalizeTargetRatio', () => {
  it('scales the ratio to 100 and rounds to one decimal', () => {
    expect(normalizeTargetRatio([2, 1, 1])).toEqual([50, 25, 25]);
    expect(normalizeTargetRatio([1, 1, 1])).toEqual([33.3, 33.3, 33.3]);
  });

  it('treats negative or non-numeric parts as 0', () => {
    expect(normalizeTargetRatio([-5, 10, 10])).toEqual([0, 50, 50]);
    expect(normalizeTargetRatio(['a', 1, 3])).toEqual([0, 25, 75]);
  });

  it('falls back to [50, 25, 25] for a wrong shape or a zero sum', () => {
    expect(normalizeTargetRatio(null)).toEqual([50, 25, 25]);
    expect(normalizeTargetRatio([1, 2])).toEqual([50, 25, 25]);
    expect(normalizeTargetRatio([0, 0, 0])).toEqual([50, 25, 25]);
  });
});

describe('getEffectiveCarbs / getEffectiveFat', () => {
  it('uses carbs, or sugars when carbs is 0 or missing', () => {
    expect(getEffectiveCarbs({ carbs: 30, sugars: 5 })).toBe(30);
    expect(getEffectiveCarbs({ carbs: 0, sugars: 5 })).toBe(5);
    expect(getEffectiveCarbs({ carbs: null, sugars: null })).toBe(0);
  });

  it('uses fat, or the sum of detailed fats when fat is 0 or missing', () => {
    expect(getEffectiveFat({ fat: 10, sat_fat: 3 })).toBe(10);
    expect(
      getEffectiveFat({ fat: 0, sat_fat: 1, trans_fat: null, un_sat_fat: 2 }),
    ).toBe(3);
    expect(getEffectiveFat({ fat: null })).toBe(0);
  });
});

describe('clampScore', () => {
  it('keeps the value between 0 and 100', () => {
    expect(clampScore(-5)).toBe(0);
    expect(clampScore(42)).toBe(42);
    expect(clampScore(150)).toBe(100);
  });
});

describe('getMacroRatioFromMenu / getRemainingMacroRatio', () => {
  it('turns grams into kcal ratios (4/4/9 kcal per g)', () => {
    // 50g×4=200, 30g×4=120, 20g×9=180 → 합 500 → 40 / 24 / 36
    expect(
      getMacroRatioFromMenu({ carbs: 50, protein: 30, fat: 20 }, [1, 1, 1]),
    ).toEqual([40, 24, 36]);
    // 25×4=100, 25×4=100, 0 → 50 / 50 / 0
    expect(
      getRemainingMacroRatio({ carbs: 25, protein: 25, fat: 0 }, [1, 1, 1]),
    ).toEqual([50, 50, 0]);
  });

  it('returns the fallback ratio when there are no macro calories', () => {
    expect(getMacroRatioFromMenu({}, [50, 25, 25])).toEqual([50, 25, 25]);
    expect(
      getRemainingMacroRatio({ carbs: 0, protein: 0, fat: 0 }, [60, 20, 20]),
    ).toEqual([60, 20, 20]);
  });
});

describe('calculateMacroOveragePenalty', () => {
  const target = { carbs: 250, protein: 100, fat: 50 };

  it('is 0 when nothing is over the daily target', () => {
    expect(
      calculateMacroOveragePenalty(
        { carbs: 50, protein: 20, fat: 10 },
        { carbs: 0, protein: 0, fat: 0 },
        target,
      ),
    ).toBe(0);
  });

  it('adds overage ratio × menu ratio × weight × 100 per macro', () => {
    // 탄수: (50/250)×(50/250)×1×100 = 4, 지방: (10/50)×(10/50)×1.25×100 = 5
    expect(
      calculateMacroOveragePenalty(
        { carbs: 50, protein: 20, fat: 10 },
        { carbs: 50, protein: 0, fat: 10 },
        target,
      ),
    ).toBeCloseTo(9, 10);
  });
});

describe('calculateIntentScore', () => {
  const menu = {
    name: '빅맥',
    brand: '맥도날드',
    category: '버거',
    protein: 25,
    calories: 550,
    carbs: 0,
    sugars: 30,
    fat: 0,
    sat_fat: 20,
  };

  it('adds and subtracts per brand, category, keyword and nutrition focus', () => {
    // 50 - 35(다른 브랜드) + 16(카테고리) + 6(키워드 '빅맥') + 14(단백질 25g) - 8(550kcal > 450)
    expect(
      calculateIntentScore(
        menu,
        buildIntent({
          desired_brand: '버거킹',
          desired_category: '버거',
          keywords: ['빅맥', '치즈'],
          nutrition_focus: ['high_protein', 'light_meal'],
        }),
      ),
    ).toBe(43);
  });

  it('uses effective carbs/fat for low_carb and high_fat', () => {
    // 50 + 0(유효 탄수 30g > 20) + 12(유효 지방 20g >= 18) + 10(550 >= 500) + 0(당 30g > 8)
    expect(
      calculateIntentScore(
        menu,
        buildIntent({
          nutrition_focus: ['low_carb', 'high_fat', 'hearty_meal', 'low_sugar'],
        }),
      ),
    ).toBe(72);
  });

  it('clamps to 100', () => {
    // 50 + 30 + 16 + 6 + 14 = 116 → 100
    expect(
      calculateIntentScore(
        menu,
        buildIntent({
          desired_brand: '맥도날드',
          desired_category: '버거',
          keywords: ['빅맥'],
          nutrition_focus: ['high_protein'],
        }),
      ),
    ).toBe(100);
  });
});

describe('buildRecommendationBasis', () => {
  const userInfo = { target_calories: 2000, target_ratio: [50, 25, 25] };
  const dailyNutrition = { calories: 800, carbs: 100, protein: 40, fat: 30 };

  it('mixes the meal slot share with the remaining budget', () => {
    const basis = buildRecommendationBasis(
      userInfo,
      dailyNutrition,
      1,
      null,
      MEAL_TIME_SHARE_MAP,
    );

    expect(basis.targetRatio).toEqual([50, 25, 25]);
    expect(basis.dailyNutrition).toBe(dailyNutrition);
    // 2000×0.5/4, 2000×0.25/4, 2000×0.25/9
    expect(basis.targetMacroGrams.carbs).toBe(250);
    expect(basis.targetMacroGrams.protein).toBe(125);
    expect(basis.targetMacroGrams.fat).toBeCloseTo(55.556, 3);
    expect(basis.remainingCalories).toBe(1200);
    expect(basis.macroOverages).toEqual({ carbs: 0, protein: 0, fat: 0 });
    expect(basis.remainingMacros.carbs).toBe(150);
    expect(basis.remainingMacros.protein).toBe(85);
    expect(basis.remainingMacros.fat).toBeCloseTo(25.556, 3);
    // 점심 몫 2000×0.34=680, 남은 끼니 4 → 1200/4=300, 680×0.45 + 300×0.55 = 471
    expect(basis.targetMealCalories).toBeCloseTo(471, 10);
  });

  it('applies light ×0.7 and hearty ×1.18', () => {
    expect(
      buildRecommendationBasis(
        userInfo,
        dailyNutrition,
        1,
        'light',
        MEAL_TIME_SHARE_MAP,
      ).targetMealCalories,
    ).toBeCloseTo(329.7, 10);
    expect(
      buildRecommendationBasis(
        userInfo,
        dailyNutrition,
        1,
        'hearty',
        MEAL_TIME_SHARE_MAP,
      ).targetMealCalories,
    ).toBeCloseTo(555.78, 10);
  });

  it('uses 60% of the slot when the budget is used up, and records overages', () => {
    const basis = buildRecommendationBasis(
      userInfo,
      { calories: 2500, carbs: 300, protein: 40, fat: 30 },
      1,
      null,
      MEAL_TIME_SHARE_MAP,
    );

    expect(basis.remainingCalories).toBe(0);
    expect(basis.macroOverages.carbs).toBe(50);
    expect(basis.remainingMacros.carbs).toBe(0);
    // 680×0.45 + (680×0.6)×0.55 = 306 + 224.4
    expect(basis.targetMealCalories).toBeCloseTo(530.4, 10);
  });

  it('keeps the meal target at least 120 kcal', () => {
    // 야식 몫 100×0.06=6, 남은 끼니 1 → 100, 6×0.45 + 100×0.55 = 57.7 → 120
    expect(
      buildRecommendationBasis(
        { target_calories: 100, target_ratio: [50, 25, 25] },
        { calories: 0, carbs: 0, protein: 0, fat: 0 },
        4,
        null,
        MEAL_TIME_SHARE_MAP,
      ).targetMealCalories,
    ).toBe(120);
  });
});

describe('scoreMenu', () => {
  it('combines the sub scores with fixed weights (hand-computed)', () => {
    const userInfo = {
      target_calories: 2000,
      target_ratio: [50, 25, 25],
      goal: 0,
    };
    const basis = buildRecommendationBasis(
      userInfo,
      { calories: 800, carbs: 100, protein: 40, fat: 30 },
      1,
      null,
      MEAL_TIME_SHARE_MAP,
    );
    const menu = {
      name: '닭가슴살 덮밥',
      brand: null,
      category: '덮밥',
      calories: 500,
      carbs: 50,
      protein: 30,
      fat: 20,
      sugars: 5,
      weight: 400,
    };

    // 칼로리: 100 - |500-471|/471×100 = 93.84
    // 탄단지: 메뉴 [40,24,36] vs 남은 [51.28,29.06,19.66] → 거리 32.68 → 100 - 32.68/1.8 = 81.84
    // 목표(감량): 55 + 0.24×120 - 1.25×18 - 0.01×900 = 52.3
    // 포만감: 0.24×220 + (400/500)×160 = 180.8 → 100, 당: 100 - 0.01×1200 = 88, 의도: 50
    // 합: 93.84×0.24 + 81.84×0.24 + 52.3×0.16 + 100×0.16 + 88×0.1 + 50×0.1 = 80.33
    expect(scoreMenu(menu, buildIntent(), userInfo, basis)).toEqual({
      finalScore: 80.3,
      calorieScore: 93.8,
      macroScore: 81.8,
      goalScore: 52.3,
      satietyScore: 100,
      sugarScore: 88,
      intentScore: 50,
      localReason:
        '닭가슴살 덮밥: 현재 끼니 기준에 잘 맞아, 남은 탄단지 흐름에 맞아, 포만감 효율이 좋아, 당 부담이 덜해.',
    });
  });
});

describe('buildLocalReason', () => {
  it('falls back to a neutral sentence when no score reaches 75', () => {
    expect(
      buildLocalReason(
        { name: '김밥' },
        {
          calorieScore: 74,
          macroScore: 10,
          goalScore: 100,
          satietyScore: 0,
          sugarScore: 74.9,
          intentScore: 50,
        },
      ),
    ).toBe('김밥: 여러 기준에서 무난한 균형형 선택이야.');
  });

  it('lists the intent reason when intentScore >= 75', () => {
    expect(
      buildLocalReason(
        { name: '와퍼' },
        {
          calorieScore: 0,
          macroScore: 0,
          goalScore: 0,
          satietyScore: 0,
          sugarScore: 0,
          intentScore: 75,
        },
      ),
    ).toBe('와퍼: 브랜드/카테고리/영양 의도와 맞아.');
  });
});

describe('formatAmount', () => {
  it('shows unit quantity and rounded weight with g or ml', () => {
    expect(
      formatAmount({ unit: 1, unit_quantity: '1컵', weight: 250.04 }),
    ).toBe('1컵 (250ml)');
    expect(formatAmount({ unit: 0, unit_quantity: null, weight: null })).toBe(
      '인분 (0g)',
    );
  });
});
