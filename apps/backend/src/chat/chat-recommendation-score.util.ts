import type { UserInfoEntity } from '../auth/entity/user/userInfo.entity';
import type { MenuEntity } from '../home/entity/menu.entity';
import {
  roundNullableToOneDecimal,
  roundToOneDecimal,
} from '../utils/number.util';
import type { ParsedChatIntent } from './chat-intent.util';

// 채팅 일반 추천의 규칙 점수 순수 함수.
// 분리 지도(#23)의 "04 추천 규칙 점수" 묶음(#41에서 옮김). 핵심 범위가 아니다(#23 결정 3).
// 끼니별 칼로리 몫(mealTimeShareMap)은 buildRecommendationBasis 인자로 받는다.
// 값은 아래 MEAL_TIME_SHARE_MAP 하나이고 ChatService 필드와 ChatMealFeedbackBuilder가 함께 넘긴다(#67 결정).

// 하루 목표 칼로리 중 끼니별 몫(0 아침, 1 점심, 2 저녁, 3 간식, 4 야식). ChatService 필드에서 값 그대로 옮겼다(#67).
// ChatService와 ChatMealFeedbackBuilder가 같은 배열을 함께 쓰므로 실행 중에도 바꿀 수 없게 얼린다.
export const MEAL_TIME_SHARE_MAP: readonly number[] = Object.freeze([
  0.24, 0.34, 0.28, 0.08, 0.06,
]);

export type DailyNutrition = {
  calories: number;
  carbs: number;
  protein: number;
  fat: number;
};

export type MacroAmounts = {
  carbs: number;
  protein: number;
  fat: number;
};

export type ScoreBreakdown = {
  finalScore: number;
  calorieScore: number;
  macroScore: number;
  goalScore: number;
  satietyScore: number;
  sugarScore: number;
  intentScore: number;
  localReason: string;
};

export type RecommendationBasis = ReturnType<typeof buildRecommendationBasis>;

// 오늘 먹은 양과 목표로 이번 끼니의 목표 칼로리·남은 탄단지·초과 탄단지를 계산한다.
// mealTimeShareMap[mealTime]은 하루 목표 중 이 끼니 몫(0 아침 ~ 4 야식).
export const buildRecommendationBasis = (
  userInfo: UserInfoEntity,
  dailyNutrition: DailyNutrition,
  mealTime: number,
  amountPreference: ParsedChatIntent['amount_preference'],
  mealTimeShareMap: readonly number[],
) => {
  // 사용자 목표 비율을 100% 기준으로 정규화하고, 하루 목표를 gram 단위로 환산합니다.
  const targetRatio = normalizeTargetRatio(userInfo.target_ratio);
  const targetMacroGrams = {
    carbs: (userInfo.target_calories * targetRatio[0]) / 100 / 4,
    protein: (userInfo.target_calories * targetRatio[1]) / 100 / 4,
    fat: (userInfo.target_calories * targetRatio[2]) / 100 / 9,
  };

  // 남은 예산을 기준으로 현재 끼니에서 어느 정도 칼로리를 쓰는 게 적절한지 계산합니다.
  const remainingCalories = Math.max(
    userInfo.target_calories - dailyNutrition.calories,
    0,
  );
  const macroOverages = {
    carbs: Math.max(dailyNutrition.carbs - targetMacroGrams.carbs, 0),
    protein: Math.max(dailyNutrition.protein - targetMacroGrams.protein, 0),
    fat: Math.max(dailyNutrition.fat - targetMacroGrams.fat, 0),
  };
  const remainingMacros = {
    carbs: Math.max(targetMacroGrams.carbs - dailyNutrition.carbs, 0),
    protein: Math.max(targetMacroGrams.protein - dailyNutrition.protein, 0),
    fat: Math.max(targetMacroGrams.fat - dailyNutrition.fat, 0),
  };

  const remainingMealCount = Math.max(5 - mealTime, 1);
  const slotCalories = userInfo.target_calories * mealTimeShareMap[mealTime];
  const dynamicCalories =
    remainingCalories > 0
      ? remainingCalories / remainingMealCount
      : slotCalories * 0.6;
  let targetMealCalories = slotCalories * 0.45 + dynamicCalories * 0.55;

  // 가볍게/든든하게 같은 채팅 의도를 끼니 목표 칼로리에 반영합니다.
  if (amountPreference === 'light') {
    targetMealCalories *= 0.7;
  }
  if (amountPreference === 'hearty') {
    targetMealCalories *= 1.18;
  }

  targetMealCalories = Math.max(
    120,
    Math.min(targetMealCalories, userInfo.target_calories),
  );

  return {
    targetRatio,
    dailyNutrition,
    remainingCalories,
    remainingMacros,
    macroOverages,
    targetMacroGrams,
    targetMealCalories,
  };
};

export const normalizeTargetRatio = (targetRatio: number[]): number[] => {
  // DB 값이 비정상이더라도 기본 비율로 안전하게 fallback 합니다.
  if (!Array.isArray(targetRatio) || targetRatio.length !== 3) {
    return [50, 25, 25];
  }

  const safeRatio = targetRatio.map((value) => Math.max(Number(value) || 0, 0));
  const sum = safeRatio.reduce((acc, value) => acc + value, 0);

  if (sum <= 0) {
    return [50, 25, 25];
  }

  return safeRatio.map((value) => roundToOneDecimal((value / sum) * 100));
};

export const getEffectiveCarbs = (menu: MenuEntity): number => {
  const carbs = menu.carbs ?? 0;

  if (carbs !== 0) {
    return carbs;
  }

  return menu.sugars ?? carbs;
};

export const getEffectiveFat = (menu: MenuEntity): number => {
  const fat = menu.fat ?? 0;

  if (fat !== 0) {
    return fat;
  }

  const detailedFats = [menu.sat_fat, menu.trans_fat, menu.un_sat_fat].filter(
    (value): value is number => value !== null && value !== undefined,
  );

  return detailedFats.length > 0
    ? detailedFats.reduce((sum, value) => sum + value, 0)
    : fat;
};

export const scoreMenu = (
  menu: MenuEntity,
  intent: ParsedChatIntent,
  userInfo: UserInfoEntity,
  basis: RecommendationBasis,
): ScoreBreakdown => {
  // 메뉴별 점수는 칼로리 적합도, 탄단지 적합도, 목표 적합도, 포만감, 당 밀도, 의도 매칭으로 구성합니다.
  const calories = menu.calories ?? 0;
  const carbs = getEffectiveCarbs(menu);
  const protein = menu.protein ?? 0;
  const fat = getEffectiveFat(menu);
  const sugars = menu.sugars ?? 0;
  const weight = menu.weight ?? 0;

  // 남은 탄단지 비율과 메뉴의 실제 탄단지 비율이 가까울수록 높은 점수를 줍니다.
  const menuMacroRatio = getMacroRatioFromMenu(menu, basis.targetRatio);
  const remainingRatio = getRemainingMacroRatio(
    basis.remainingMacros,
    basis.targetRatio,
  );
  const macroDistance =
    Math.abs(menuMacroRatio[0] - remainingRatio[0]) +
    Math.abs(menuMacroRatio[1] - remainingRatio[1]) +
    Math.abs(menuMacroRatio[2] - remainingRatio[2]);

  const calorieGap = Math.abs(calories - basis.targetMealCalories);
  const calorieScore = clampScore(
    100 - (calorieGap / Math.max(basis.targetMealCalories, 1)) * 100,
  );
  const macroOveragePenalty = calculateMacroOveragePenalty(
    { carbs, protein, fat },
    basis.macroOverages,
    basis.targetMacroGrams,
  );
  const macroScore = clampScore(
    100 - macroDistance / 1.8 - macroOveragePenalty,
  );

  // 포만감 효율은 "단백질 칼로리 비율"과 "중량 대비 칼로리"를 함께 반영합니다.
  const proteinCalorieRatio = calories > 0 ? (protein * 4) / calories : 0;
  const calorieDensity =
    weight > 0 ? calories / weight : calories > 0 ? calories / 100 : 0;
  const sugarDensity = calories > 0 ? sugars / calories : 0;

  // 사용자 목표(감량/유지/증량)에 따라 서로 다른 가중치로 보정합니다.
  let goalScore = 55;
  switch (userInfo.goal) {
    case 0:
      goalScore += proteinCalorieRatio * 120;
      goalScore -= calorieDensity * 18;
      goalScore -= sugarDensity * 900;
      break;
    case 1:
      goalScore += proteinCalorieRatio * 70;
      goalScore -= Math.abs(calories - basis.targetMealCalories) / 12;
      goalScore -= sugarDensity * 450;
      break;
    case 2:
      goalScore +=
        Math.min(calories / Math.max(basis.targetMealCalories, 1), 1.4) * 28;
      goalScore += proteinCalorieRatio * 80;
      goalScore -= sugarDensity * 280;
      break;
  }
  goalScore = clampScore(goalScore);

  const satietyScore = clampScore(
    proteinCalorieRatio * 220 +
      (weight > 0 ? (weight / Math.max(calories, 1)) * 160 : 0),
  );
  const sugarScore = clampScore(100 - sugarDensity * 1200);
  const intentScore = calculateIntentScore(menu, intent);

  // 최종 점수는 각 세부 점수를 가중합으로 합칩니다.
  const finalScore =
    calorieScore * 0.24 +
    macroScore * 0.24 +
    goalScore * 0.16 +
    satietyScore * 0.16 +
    sugarScore * 0.1 +
    intentScore * 0.1;

  return {
    finalScore: roundToOneDecimal(finalScore),
    calorieScore: roundToOneDecimal(calorieScore),
    macroScore: roundToOneDecimal(macroScore),
    goalScore: roundToOneDecimal(goalScore),
    satietyScore: roundToOneDecimal(satietyScore),
    sugarScore: roundToOneDecimal(sugarScore),
    intentScore: roundToOneDecimal(intentScore),
    localReason: buildLocalReason(menu, {
      calorieScore,
      macroScore,
      goalScore,
      satietyScore,
      sugarScore,
      intentScore,
    }),
  };
};

export const clampScore = (value: number): number => {
  return Math.max(0, Math.min(value, 100));
};

export const getMacroRatioFromMenu = (
  menu: MenuEntity,
  fallbackRatio: number[],
): number[] => {
  // 메뉴 영양성분을 kcal 기준 탄단지 비율로 환산합니다.
  const carbsCalories = getEffectiveCarbs(menu) * 4;
  const proteinCalories = (menu.protein ?? 0) * 4;
  const fatCalories = getEffectiveFat(menu) * 9;
  const totalMacroCalories = carbsCalories + proteinCalories + fatCalories;

  if (totalMacroCalories <= 0) {
    return fallbackRatio;
  }

  return [
    (carbsCalories / totalMacroCalories) * 100,
    (proteinCalories / totalMacroCalories) * 100,
    (fatCalories / totalMacroCalories) * 100,
  ];
};

export const getRemainingMacroRatio = (
  remainingMacros: MacroAmounts,
  fallbackRatio: number[],
): number[] => {
  // 오늘 남은 탄단지 목표도 같은 기준으로 kcal 비율화해서 비교에 사용합니다.
  const carbsCalories = remainingMacros.carbs * 4;
  const proteinCalories = remainingMacros.protein * 4;
  const fatCalories = remainingMacros.fat * 9;
  const total = carbsCalories + proteinCalories + fatCalories;

  if (total <= 0) {
    return fallbackRatio;
  }

  return [
    (carbsCalories / total) * 100,
    (proteinCalories / total) * 100,
    (fatCalories / total) * 100,
  ];
};

export const calculateMacroOveragePenalty = (
  menuMacros: MacroAmounts,
  macroOverages: MacroAmounts,
  targetMacroGrams: MacroAmounts,
): number => {
  const macroPenaltyWeights: MacroAmounts = {
    carbs: 1,
    protein: 0.45,
    fat: 1.25,
  };

  return (Object.keys(menuMacros) as Array<keyof MacroAmounts>).reduce(
    (penalty, macro) => {
      const target = Math.max(targetMacroGrams[macro], 1);
      const overageRatio = macroOverages[macro] / target;

      if (overageRatio <= 0) {
        return penalty;
      }

      const menuRatio = menuMacros[macro] / target;

      return (
        penalty + overageRatio * menuRatio * macroPenaltyWeights[macro] * 100
      );
    },
    0,
  );
};

export const calculateIntentScore = (
  menu: MenuEntity,
  intent: ParsedChatIntent,
): number => {
  // 사용자가 말한 브랜드/카테고리/영양 키워드를 얼마나 잘 만족하는지 별도로 점수화합니다.
  let score = 50;
  const searchable =
    `${menu.name} ${menu.brand ?? ''} ${menu.category ?? ''}`.toLowerCase();

  if (intent.desired_brand) {
    score += (menu.brand ?? '')
      .toLowerCase()
      .includes(intent.desired_brand.toLowerCase())
      ? 30
      : -35;
  }

  if (intent.desired_category) {
    score += searchable.includes(intent.desired_category.toLowerCase())
      ? 16
      : -10;
  }

  intent.keywords.forEach((keyword) => {
    if (searchable.includes(keyword.toLowerCase())) {
      score += 6;
    }
  });

  intent.nutrition_focus.forEach((focus) => {
    switch (focus) {
      case 'high_protein':
        score += (menu.protein ?? 0) >= 20 ? 14 : 0;
        break;
      case 'high_fat':
        score += getEffectiveFat(menu) >= 18 ? 12 : 0;
        break;
      case 'low_carb':
        score += getEffectiveCarbs(menu) <= 20 ? 12 : 0;
        break;
      case 'low_sugar':
        score += (menu.sugars ?? 0) <= 8 ? 10 : 0;
        break;
      case 'light_meal':
        score += (menu.calories ?? 0) <= 450 ? 10 : -8;
        break;
      case 'hearty_meal':
        score += (menu.calories ?? 0) >= 500 ? 10 : -6;
        break;
    }
  });

  return clampScore(score);
};

export const buildLocalReason = (
  menu: MenuEntity,
  scores: Omit<ScoreBreakdown, 'finalScore' | 'localReason'>,
): string => {
  // Gemini 설명 생성이 실패할 때를 대비해 내부용 추천 사유도 함께 만들어 둡니다.
  const reasons: string[] = [];

  if (scores.calorieScore >= 75) {
    reasons.push('현재 끼니 기준에 잘 맞아');
  }
  if (scores.macroScore >= 75) {
    reasons.push('남은 탄단지 흐름에 맞아');
  }
  if (scores.satietyScore >= 75) {
    reasons.push('포만감 효율이 좋아');
  }
  if (scores.sugarScore >= 75) {
    reasons.push('당 부담이 덜해');
  }
  if (scores.intentScore >= 75) {
    reasons.push('브랜드/카테고리/영양 의도와 맞아');
  }

  if (reasons.length === 0) {
    reasons.push('여러 기준에서 무난한 균형형 선택이야');
  }

  return `${menu.name}: ${reasons.join(', ')}.`;
};

export const formatAmount = (menu: MenuEntity): string => {
  // 응답에서 바로 보여주기 좋은 "1인분 (230g)" 형태로 양을 정리합니다.
  const unitLabel = menu.unit === 1 ? 'ml' : 'g';
  return `${menu.unit_quantity ?? '인분'} (${roundNullableToOneDecimal(menu.weight) ?? 0}${unitLabel})`;
};
