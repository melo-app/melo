import type { UserInfoEntity } from '../auth/entity/user/userInfo.entity';
import { roundToOneDecimal } from '../utils/number.util';
import type {
  RecentMealNutritionContext,
  RecentMealRecordContextItem,
} from './chat-context';
import { normalizeTargetRatio } from './chat-recommendation-score.util';

// 식단 점수 피드백(핵심 범위, docs/core-scope.md)의 점수 계산 순수 함수.
// 분리 지도(#23) 11단계 1/2에서 ChatService에서 옮겼다(#66). 계산식은 바꾸지 않았다.
// 읽기(사용자 정보·식사 기록·운동 소모 칼로리 조회, 끼니별 합계)는 ChatService.mealFeedback이 하고,
// 여기서는 넘겨받은 값으로 점수만 계산한다(#66 결정).
//
// 총점 100점 = 칼로리 점수 50점 + 탄단지 비율 점수 50점(탄 17 + 단 17 + 지 16).
// - 칼로리 점수: |섭취 - 목표| / 목표 × 100(차이율, %). 절댓값이라 초과와 부족을 같게 본다.
//   목표는 감량(goal 0)이면 기본 목표 칼로리, 유지·증량이면 그날 운동 소모 칼로리를 더한 값이다.
// - 탄단지 점수: 섭취한 탄단지의 열량 비율(탄·단 4kcal/g, 지 9kcal/g)과 사용자 목표 비율(target_ratio)의 차이(%p).

export type MealFeedbackScoreContext = {
  selected_date: string;
  score: number;
  score_formula: string;
  calorie_score: {
    consumed_calories: number;
    base_target_calories: number;
    exercise_burned_calories: number;
    exercise_calories_reflected_in_target: boolean;
    adjusted_target_calories: number;
    difference_rate_percent: number;
    score: number;
    max_score: 50;
  };
  consumed_nutrition: RecentMealNutritionContext;
  macro_balance_score: {
    total_macro_calories: number;
    items: {
      carbs: MealFeedbackMacroScoreItem;
      protein: MealFeedbackMacroScoreItem;
      fat: MealFeedbackMacroScoreItem;
    };
    score: number;
    max_score: 50;
  };
  recorded_meal_slots: string[];
  meal_records: RecentMealRecordContextItem[];
};

export type MealFeedbackMacroScoreItem = {
  consumed_grams: number;
  actual_ratio_percent: number;
  target_ratio_percent: number;
  difference_percent_points: number;
  grade: '적절' | '약간 불균형' | '불균형' | '심한 불균형';
  score: number;
  max_score: number;
};

export type MealFeedbackScoreInput = {
  selectedDate: string;
  // 선택한 날짜의 끼니별 기록. 점수에는 쓰지 않고 recorded_meal_slots·meal_records로 그대로 넘긴다.
  mealRecords: RecentMealRecordContextItem[];
  // 그날 섭취 합계(끼니별 nutrition_totals를 ChatUserRecordReader.sumRecentMealNutrition으로 더한 값).
  // 반드시 위 mealRecords의 합계여야 한다. 이 함수는 둘이 맞는지 검사하지 않으므로, 다르면 점수와 함께 넘기는 기록이 서로 어긋난다.
  consumedNutrition: RecentMealNutritionContext;
  userInfo: Pick<UserInfoEntity, 'goal' | 'target_calories' | 'target_ratio'>;
  exerciseBurnedCalories: number;
};

export const buildMealFeedbackScoreContext = ({
  selectedDate,
  mealRecords,
  consumedNutrition,
  userInfo,
  exerciseBurnedCalories,
}: MealFeedbackScoreInput): MealFeedbackScoreContext => {
  const targetRatio = normalizeTargetRatio(userInfo.target_ratio);
  const baseTargetCalories = Number(userInfo.target_calories);
  const shouldReflectExerciseCalories = userInfo.goal !== 0;
  const adjustedTargetCalories = Math.max(
    baseTargetCalories +
      (shouldReflectExerciseCalories ? exerciseBurnedCalories : 0),
    1,
  );
  const calorieDifferenceRate =
    (Math.abs(consumedNutrition.calories - adjustedTargetCalories) /
      adjustedTargetCalories) *
    100;
  const calorieScore = getMealFeedbackCalorieScore(calorieDifferenceRate);
  const macroCalories = {
    carbs: consumedNutrition.carbs * 4,
    protein: consumedNutrition.protein * 4,
    fat: consumedNutrition.fat * 9,
  };
  const totalMacroCalories =
    macroCalories.carbs + macroCalories.protein + macroCalories.fat;
  const actualMacroRatios = {
    carbs:
      totalMacroCalories > 0
        ? (macroCalories.carbs / totalMacroCalories) * 100
        : 0,
    protein:
      totalMacroCalories > 0
        ? (macroCalories.protein / totalMacroCalories) * 100
        : 0,
    fat:
      totalMacroCalories > 0
        ? (macroCalories.fat / totalMacroCalories) * 100
        : 0,
  };
  const macroScoreItems = {
    carbs: buildMealFeedbackMacroScoreItem(
      consumedNutrition.carbs,
      actualMacroRatios.carbs,
      targetRatio[0],
      17,
    ),
    protein: buildMealFeedbackMacroScoreItem(
      consumedNutrition.protein,
      actualMacroRatios.protein,
      targetRatio[1],
      17,
    ),
    fat: buildMealFeedbackMacroScoreItem(
      consumedNutrition.fat,
      actualMacroRatios.fat,
      targetRatio[2],
      16,
    ),
  };
  const macroBalanceScore =
    macroScoreItems.carbs.score +
    macroScoreItems.protein.score +
    macroScoreItems.fat.score;

  return {
    selected_date: selectedDate,
    score: calorieScore + macroBalanceScore,
    score_formula: shouldReflectExerciseCalories
      ? '총점 100점 = 총 섭취 열량 점수 50점 + 탄수화물·단백질·지방의 실제 열량 비율과 목표 비율 간 오차 점수 50점. 유지 또는 증량 목표이므로 열량 목표에 해당 날짜 운동 소모 칼로리를 더함'
      : '총점 100점 = 총 섭취 열량 점수 50점 + 탄수화물·단백질·지방의 실제 열량 비율과 목표 비율 간 오차 점수 50점. 감량 목표이므로 운동 소모 칼로리와 관계없이 기본 목표 열량을 유지함',
    calorie_score: {
      consumed_calories: consumedNutrition.calories,
      base_target_calories: roundToOneDecimal(baseTargetCalories),
      exercise_burned_calories: exerciseBurnedCalories,
      exercise_calories_reflected_in_target: shouldReflectExerciseCalories,
      adjusted_target_calories: roundToOneDecimal(adjustedTargetCalories),
      difference_rate_percent: roundToOneDecimal(calorieDifferenceRate),
      score: calorieScore,
      max_score: 50,
    },
    consumed_nutrition: consumedNutrition,
    macro_balance_score: {
      total_macro_calories: roundToOneDecimal(totalMacroCalories),
      items: macroScoreItems,
      score: macroBalanceScore,
      max_score: 50,
    },
    recorded_meal_slots: Array.from(
      new Set(mealRecords.map((record) => record.meal_time_label)),
    ),
    meal_records: mealRecords,
  };
};

// 칼로리 차이율(%) → 칼로리 점수(50점 만점). 경계값은 위 구간에 포함된다(5 → 50점, 5.1 → 40점).
export const getMealFeedbackCalorieScore = (differenceRate: number): number => {
  if (differenceRate <= 5) return 50;
  if (differenceRate <= 10) return 40;
  if (differenceRate <= 15) return 30;
  if (differenceRate <= 20) return 20;
  return 10;
};

// 영양소 하나의 실제 열량 비율과 목표 비율의 차이(%p) → 등급·점수. 탄·단은 17점, 지는 16점 만점.
export const buildMealFeedbackMacroScoreItem = (
  consumedGrams: number,
  actualRatio: number,
  targetRatio: number,
  maxScore: 17 | 16,
): MealFeedbackMacroScoreItem => {
  const difference = Math.abs(actualRatio - targetRatio);
  let grade: MealFeedbackMacroScoreItem['grade'];
  let score: number;

  if (difference <= 5) {
    grade = '적절';
    score = maxScore;
  } else if (difference <= 10) {
    grade = '약간 불균형';
    score = maxScore === 17 ? 14 : 13;
  } else if (difference <= 15) {
    grade = '불균형';
    score = maxScore === 17 ? 10 : 9;
  } else {
    grade = '심한 불균형';
    score = maxScore === 17 ? 5 : 4;
  }

  return {
    consumed_grams: roundToOneDecimal(consumedGrams),
    actual_ratio_percent: roundToOneDecimal(actualRatio),
    target_ratio_percent: roundToOneDecimal(targetRatio),
    difference_percent_points: roundToOneDecimal(difference),
    grade,
    score,
    max_score: maxScore,
  };
};
