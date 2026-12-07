import type {
  RecentMealNutritionContext,
  RecentMealRecordContextItem,
} from './chat-context';
import {
  buildMealFeedbackMacroScoreItem,
  buildMealFeedbackScoreContext,
  getMealFeedbackCalorieScore,
} from './meal-feedback-score.util';

// 식단 점수(핵심 범위) 손계산 테스트. 기대값은 사람이 계산한 값이고, 계산 과정을 주석으로 남긴다.
// 열량 환산: 탄수화물·단백질 4kcal/g, 지방 9kcal/g.
// 칼로리 점수: 차이율 ≤5 → 50, ≤10 → 40, ≤15 → 30, ≤20 → 20, 그 밖 → 10.
// 탄단지 점수(만점 17/16): 차이 ≤5%p → 17/16(적절), ≤10 → 14/13(약간 불균형), ≤15 → 10/9(불균형), 그 밖 → 5/4(심한 불균형).

const nutrition = (
  calories: number,
  carbs: number,
  protein: number,
  fat: number,
): RecentMealNutritionContext => ({
  calories,
  carbs,
  protein,
  fat,
  sugars: 0,
  dietary_fiber: 0,
  sodium: 0,
});

const mealRecord = (
  mealTimeLabel: string,
  totals: RecentMealNutritionContext,
): RecentMealRecordContextItem => ({
  date: '2026-09-12',
  meal_time: 0,
  meal_time_label: mealTimeLabel,
  menus: [],
  nutrition_totals: totals,
});

describe('getMealFeedbackCalorieScore', () => {
  it('기존 서비스 테스트의 구간별 점수를 지킨다(5 → 50, 5.1 → 40, 10.1 → 30, 15.1 → 20, 20.1 → 10)', () => {
    expect(getMealFeedbackCalorieScore(5)).toBe(50);
    expect(getMealFeedbackCalorieScore(5.1)).toBe(40);
    expect(getMealFeedbackCalorieScore(10.1)).toBe(30);
    expect(getMealFeedbackCalorieScore(15.1)).toBe(20);
    expect(getMealFeedbackCalorieScore(20.1)).toBe(10);
  });

  it('차이율 0은 만점이고, 경계값(10·15·20)은 위 구간에 들어간다', () => {
    expect(getMealFeedbackCalorieScore(0)).toBe(50);
    expect(getMealFeedbackCalorieScore(10)).toBe(40);
    expect(getMealFeedbackCalorieScore(15)).toBe(30);
    expect(getMealFeedbackCalorieScore(20)).toBe(20);
    // 아무리 크게 벗어나도 최저 10점이다.
    expect(getMealFeedbackCalorieScore(100)).toBe(10);
  });
});

describe('buildMealFeedbackMacroScoreItem', () => {
  it('기존 서비스 테스트의 탄단지 점수를 지킨다(목표 50%, 실제 50·56·61·66%)', () => {
    // 차이: 0 → 적절, 6 → 약간 불균형, 11 → 불균형, 16 → 심한 불균형
    expect(buildMealFeedbackMacroScoreItem(100, 50, 50, 17).score).toBe(17);
    expect(buildMealFeedbackMacroScoreItem(100, 56, 50, 17).score).toBe(14);
    expect(buildMealFeedbackMacroScoreItem(100, 61, 50, 17).score).toBe(10);
    expect(buildMealFeedbackMacroScoreItem(100, 66, 50, 17).score).toBe(5);
    expect(buildMealFeedbackMacroScoreItem(100, 50, 50, 16).score).toBe(16);
    expect(buildMealFeedbackMacroScoreItem(100, 56, 50, 16).score).toBe(13);
    expect(buildMealFeedbackMacroScoreItem(100, 61, 50, 16).score).toBe(9);
    expect(buildMealFeedbackMacroScoreItem(100, 66, 50, 16).score).toBe(4);
  });

  it('차이 경계값(5·10·15%p)은 위 등급에 들어가고 15.1%p부터 심한 불균형이다', () => {
    expect(buildMealFeedbackMacroScoreItem(100, 55, 50, 17)).toMatchObject({
      grade: '적절',
      score: 17,
    });
    expect(buildMealFeedbackMacroScoreItem(100, 60, 50, 17)).toMatchObject({
      grade: '약간 불균형',
      score: 14,
    });
    expect(buildMealFeedbackMacroScoreItem(100, 65, 50, 17)).toMatchObject({
      grade: '불균형',
      score: 10,
    });
    expect(buildMealFeedbackMacroScoreItem(100, 65.1, 50, 17)).toMatchObject({
      grade: '심한 불균형',
      score: 5,
    });
  });

  it('목표보다 많이 먹은 것과 적게 먹은 것이 같은 크기면 같은 점수다', () => {
    // |56 - 50| = |44 - 50| = 6 → 약간 불균형
    expect(buildMealFeedbackMacroScoreItem(100, 56, 50, 17).score).toBe(14);
    expect(buildMealFeedbackMacroScoreItem(100, 44, 50, 17).score).toBe(14);
    expect(buildMealFeedbackMacroScoreItem(100, 44, 50, 16).score).toBe(13);
  });

  it('응답 항목의 g·비율·차이를 소수 첫째 자리로 반올림한다', () => {
    // 실제 100/3 = 33.33…% → 33.3, 차이 50 - 33.33… = 16.66… → 16.7(> 15이므로 심한 불균형)
    expect(buildMealFeedbackMacroScoreItem(120.04, 100 / 3, 50, 17)).toEqual({
      consumed_grams: 120,
      actual_ratio_percent: 33.3,
      target_ratio_percent: 50,
      difference_percent_points: 16.7,
      grade: '심한 불균형',
      score: 5,
      max_score: 17,
    });
  });
});

describe('buildMealFeedbackScoreContext', () => {
  it('목표 칼로리와 목표 탄단지 비율대로 먹으면 100점이다', () => {
    // 목표: 유지(goal 1), 1800kcal, 탄단지 40:30:30, 운동 0 → 조정 목표 1800
    // 섭취 1800kcal → 차이율 |1800 - 1800| / 1800 × 100 = 0 → 50점
    // 탄 180g × 4 = 720, 단 135g × 4 = 540, 지 60g × 9 = 540, 합 1800kcal
    // 비율 720/1800 = 40%, 540/1800 = 30%, 30% → 차이 0 → 17 + 17 + 16 = 50점
    // 총점 50 + 50 = 100
    const consumed = nutrition(1800, 180, 135, 60);
    const records = [mealRecord('아침', consumed)];

    expect(
      buildMealFeedbackScoreContext({
        selectedDate: '2026-09-12',
        mealRecords: records,
        consumedNutrition: consumed,
        userInfo: {
          goal: 1,
          target_calories: 1800,
          target_ratio: [40, 30, 30],
        },
        exerciseBurnedCalories: 0,
      }),
    ).toEqual({
      selected_date: '2026-09-12',
      score: 100,
      score_formula:
        '총점 100점 = 총 섭취 열량 점수 50점 + 탄수화물·단백질·지방의 실제 열량 비율과 목표 비율 간 오차 점수 50점. 유지 또는 증량 목표이므로 열량 목표에 해당 날짜 운동 소모 칼로리를 더함',
      calorie_score: {
        consumed_calories: 1800,
        base_target_calories: 1800,
        exercise_burned_calories: 0,
        exercise_calories_reflected_in_target: true,
        adjusted_target_calories: 1800,
        difference_rate_percent: 0,
        score: 50,
        max_score: 50,
      },
      consumed_nutrition: consumed,
      macro_balance_score: {
        total_macro_calories: 1800,
        items: {
          carbs: {
            consumed_grams: 180,
            actual_ratio_percent: 40,
            target_ratio_percent: 40,
            difference_percent_points: 0,
            grade: '적절',
            score: 17,
            max_score: 17,
          },
          protein: {
            consumed_grams: 135,
            actual_ratio_percent: 30,
            target_ratio_percent: 30,
            difference_percent_points: 0,
            grade: '적절',
            score: 17,
            max_score: 17,
          },
          fat: {
            consumed_grams: 60,
            actual_ratio_percent: 30,
            target_ratio_percent: 30,
            difference_percent_points: 0,
            grade: '적절',
            score: 16,
            max_score: 16,
          },
        },
        score: 50,
        max_score: 50,
      },
      recorded_meal_slots: ['아침'],
      meal_records: records,
    });
  });

  it('칼로리를 같은 크기만큼 넘치거나 모자라게 먹으면 칼로리 점수가 같다', () => {
    // 목표: 감량(goal 0), 2000kcal, 운동 300kcal는 감량이라 더하지 않음 → 조정 목표 2000
    // 초과 2200: |2200 - 2000| / 2000 × 100 = 10 → 40점
    // 부족 1800: |1800 - 2000| / 2000 × 100 = 10 → 40점
    const build = (calories: number) =>
      buildMealFeedbackScoreContext({
        selectedDate: '2026-09-12',
        mealRecords: [],
        consumedNutrition: nutrition(calories, 0, 0, 0),
        userInfo: {
          goal: 0,
          target_calories: 2000,
          target_ratio: [50, 25, 25],
        },
        exerciseBurnedCalories: 300,
      }).calorie_score;

    const over = build(2200);
    const under = build(1800);

    expect(over).toMatchObject({
      adjusted_target_calories: 2000,
      exercise_calories_reflected_in_target: false,
      difference_rate_percent: 10,
      score: 40,
    });
    expect(under).toMatchObject({
      adjusted_target_calories: 2000,
      difference_rate_percent: 10,
      score: 40,
    });
  });

  it.each([
    // 기존 서비스 테스트와 같은 입력·기대값: 목표 1200kcal, 운동 100kcal
    // 감량(0)은 1200 그대로, 유지(1)·증량(2)은 1200 + 100 = 1300
    { goal: 0, adjustedTarget: 1200, reflected: false },
    { goal: 1, adjustedTarget: 1300, reflected: true },
    { goal: 2, adjustedTarget: 1300, reflected: true },
  ])(
    'goal $goal이면 운동 소모 칼로리를 목표에 반영하는지가 정해진다',
    ({ goal, adjustedTarget, reflected }) => {
      const context = buildMealFeedbackScoreContext({
        selectedDate: '2026-09-12',
        mealRecords: [],
        consumedNutrition: nutrition(0, 0, 0, 0),
        userInfo: { goal, target_calories: 1200, target_ratio: [50, 20, 30] },
        exerciseBurnedCalories: 100,
      });

      expect(context.calorie_score.exercise_burned_calories).toBe(100);
      expect(context.calorie_score.exercise_calories_reflected_in_target).toBe(
        reflected,
      );
      expect(context.calorie_score.adjusted_target_calories).toBe(
        adjustedTarget,
      );
    },
  );

  it('증량 목표는 운동 칼로리를 더한 목표로 차이율을 계산한다', () => {
    // 목표 1800 + 운동 200 = 2000, 섭취 1500 → |1500 - 2000| / 2000 × 100 = 25 → 10점
    const context = buildMealFeedbackScoreContext({
      selectedDate: '2026-09-12',
      mealRecords: [],
      consumedNutrition: nutrition(1500, 0, 0, 0),
      userInfo: { goal: 2, target_calories: 1800, target_ratio: [50, 25, 25] },
      exerciseBurnedCalories: 200,
    });

    expect(context.calorie_score).toMatchObject({
      adjusted_target_calories: 2000,
      difference_rate_percent: 25,
      score: 10,
    });
  });

  it('기존 mealFeedback 통합 테스트의 입력이면 36점이다', () => {
    // 목표: 유지(goal 1), 1200 + 운동 100 = 1300kcal, 탄단지 50:20:30
    // 섭취 500kcal → |500 - 1300| / 1300 × 100 = 61.53… → 61.5 → 10점
    // 탄 96g × 4 = 384, 단 21g × 4 = 84, 지 4g × 9 = 36, 합 504kcal
    // 탄 384/504 = 76.19…% → 차이 26.19… → 26.2 → 심한 불균형 5점
    // 단 84/504 = 16.66…% → 차이 3.33… → 3.3 → 적절 17점
    // 지 36/504 = 7.14…% → 차이 22.85… → 22.9 → 심한 불균형 4점
    // 총점 10 + 5 + 17 + 4 = 36
    const context = buildMealFeedbackScoreContext({
      selectedDate: '2026-09-12',
      mealRecords: [],
      consumedNutrition: nutrition(500, 96, 21, 4),
      userInfo: { goal: 1, target_calories: 1200, target_ratio: [50, 20, 30] },
      exerciseBurnedCalories: 100,
    });

    expect(context.score).toBe(36);
    expect(context.calorie_score).toMatchObject({
      difference_rate_percent: 61.5,
      score: 10,
    });
    expect(context.macro_balance_score.total_macro_calories).toBe(504);
    expect(context.macro_balance_score.items.carbs).toMatchObject({
      actual_ratio_percent: 76.2,
      difference_percent_points: 26.2,
      score: 5,
    });
    expect(context.macro_balance_score.items.protein).toMatchObject({
      actual_ratio_percent: 16.7,
      difference_percent_points: 3.3,
      score: 17,
    });
    expect(context.macro_balance_score.items.fat).toMatchObject({
      actual_ratio_percent: 7.1,
      difference_percent_points: 22.9,
      score: 4,
    });
    expect(context.macro_balance_score.score).toBe(26);
  });

  it('아무것도 먹지 않았으면 칼로리 10점, 탄단지 비율은 모두 0%로 본다', () => {
    // 섭취 0 → |0 - 2000| / 2000 × 100 = 100 → 10점
    // 탄단지 열량 합 0 → 실제 비율은 0%로 둔다(0으로 나누지 않음)
    // 목표 50:25:25와 차이 50·25·25 → 모두 심한 불균형 → 5 + 5 + 4 = 14점
    // 총점 10 + 14 = 24
    const context = buildMealFeedbackScoreContext({
      selectedDate: '2026-09-12',
      mealRecords: [],
      consumedNutrition: nutrition(0, 0, 0, 0),
      userInfo: { goal: 1, target_calories: 2000, target_ratio: [50, 25, 25] },
      exerciseBurnedCalories: 0,
    });

    expect(context.calorie_score).toMatchObject({
      difference_rate_percent: 100,
      score: 10,
    });
    expect(context.macro_balance_score.total_macro_calories).toBe(0);
    expect(
      Object.values(context.macro_balance_score.items).map((item) => [
        item.actual_ratio_percent,
        item.difference_percent_points,
        item.score,
      ]),
    ).toEqual([
      [0, 50, 5],
      [0, 25, 5],
      [0, 25, 4],
    ]);
    expect(context.score).toBe(24);
  });

  it('목표 칼로리가 0이면 조정 목표를 1kcal로 두어 0으로 나누지 않는다', () => {
    // 감량(goal 0), 목표 0 → max(0, 1) = 1
    // 섭취 0: |0 - 1| / 1 × 100 = 100 → 10점
    // 섭취 500: |500 - 1| / 1 × 100 = 49900 → 10점
    const build = (calories: number) =>
      buildMealFeedbackScoreContext({
        selectedDate: '2026-09-12',
        mealRecords: [],
        consumedNutrition: nutrition(calories, 0, 0, 0),
        userInfo: { goal: 0, target_calories: 0, target_ratio: [50, 25, 25] },
        exerciseBurnedCalories: 0,
      }).calorie_score;

    expect(build(0)).toMatchObject({
      base_target_calories: 0,
      adjusted_target_calories: 1,
      difference_rate_percent: 100,
      score: 10,
    });
    expect(build(500)).toMatchObject({
      adjusted_target_calories: 1,
      difference_rate_percent: 49900,
      score: 10,
    });
  });

  it.each([
    // 합이 100이 아니면 비율로 바꾼다: [2, 1, 1] → 2/4 = 50%, 1/4 = 25%, 25%
    { targetRatio: [2, 1, 1] },
    // 합이 0이거나 세 값이 아니면 기본 비율 [50, 25, 25]
    { targetRatio: [0, 0, 0] },
    { targetRatio: [50, 50] },
  ])(
    '목표 탄단지 비율 $targetRatio는 50:25:25로 정규화해 비교한다',
    ({ targetRatio }) => {
      const context = buildMealFeedbackScoreContext({
        selectedDate: '2026-09-12',
        mealRecords: [],
        consumedNutrition: nutrition(0, 0, 0, 0),
        userInfo: { goal: 1, target_calories: 2000, target_ratio: targetRatio },
        exerciseBurnedCalories: 0,
      });

      expect(
        Object.values(context.macro_balance_score.items).map(
          (item) => item.target_ratio_percent,
        ),
      ).toEqual([50, 25, 25]);
    },
  );

  it('기록된 끼니 이름은 중복 없이 기록 순서대로 남긴다', () => {
    const records = [
      mealRecord('아침', nutrition(300, 0, 0, 0)),
      mealRecord('점심', nutrition(500, 0, 0, 0)),
      mealRecord('아침', nutrition(100, 0, 0, 0)),
    ];

    const context = buildMealFeedbackScoreContext({
      selectedDate: '2026-09-12',
      mealRecords: records,
      consumedNutrition: nutrition(900, 0, 0, 0),
      userInfo: { goal: 1, target_calories: 2000, target_ratio: [50, 25, 25] },
      exerciseBurnedCalories: 0,
    });

    expect(context.recorded_meal_slots).toEqual(['아침', '점심']);
    expect(context.meal_records).toBe(records);
  });
});
