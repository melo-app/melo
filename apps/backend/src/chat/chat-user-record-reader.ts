import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, IsNull, Not, Repository } from 'typeorm';
import { UserInfoEntity } from '../auth/entity/user/userInfo.entity';
import { MenuEntity } from '../home/entity/menu.entity';
import { MealEntity } from '../home/entity/meal.entity';
import { WorkoutRecordEntity } from '../home/entity/workout-record.entity';
import { WeightStepsEntity } from '../home/entity/weight-steps.entity';
import { WaterIntakeEntity } from '../home/entity/water-intake.entity';
import { roundToOneDecimal } from '../utils/number.util';
import { getRecordedWeightMultiplier } from '../utils/recorded-nutrition.util';
import { stripPublicMenuSourcePrefix } from '../utils/menu-name.util';
import {
  DailyNutrition,
  getEffectiveCarbs,
  getEffectiveFat,
} from './chat-recommendation-score.util';
import {
  CHAT_RECORD_CONTEXT_DAYS,
  CHAT_STEPS_CONTEXT_DAYS,
  CHAT_WEIGHT_CONTEXT_DAYS,
  RecentMealNutritionContext,
  RecentMealRecordContextItem,
  RecentStepRecordContextItem,
  RecentWaterIntakeContextItem,
  RecentWeightRecordContextItem,
  RecentWorkoutRecordContextItem,
} from './chat-context';

// 채팅 문맥에 넣을 사용자 프로필·기록(식사·운동·체중·걸음·물) 조회. 분리 지도(#23)의 "16 사용자 기록 컨텍스트 조회" 묶음(#48에서 ChatService에서 옮김).
// 기간 계산 함수 getRecentRecordDateRange·formatLocalDate·getDateOnlyRange는 타임존 묶음(17)이지만 이 묶음에서만 써서
// 본문을 바꾸지 않고 함께 옮겼다(#48 결정). 서버 로컬 시간 기준이고, 요청 없이 고치지 않는다(apps/backend/CLAUDE.md).
// 다른 묶음도 쓰는 나머지 날짜 함수(formatKoreaDate 등)는 ChatService에 남아 있다.

export type DailyMealSnapshot = {
  nutrition: DailyNutrition;
  recentMenuNames: string[];
};

@Injectable()
export class ChatUserRecordReader {
  private readonly mealTimeLabelMap = ['아침', '점심', '저녁', '간식', '야식'];

  constructor(
    @InjectRepository(UserInfoEntity)
    private readonly userInfoRepository: Repository<UserInfoEntity>,
    @InjectRepository(MealEntity)
    private readonly mealRepository: Repository<MealEntity>,
    @InjectRepository(WorkoutRecordEntity)
    private readonly workoutRecordRepository: Repository<WorkoutRecordEntity>,
    @InjectRepository(WeightStepsEntity)
    private readonly weightStepsRepository: Repository<WeightStepsEntity>,
    @InjectRepository(WaterIntakeEntity)
    private readonly waterIntakeRepository: Repository<WaterIntakeEntity>,
  ) {}

  async getRequiredUserInfo(userId: number): Promise<UserInfoEntity> {
    const userInfo = await this.userInfoRepository.findOne({
      where: { user: { id: userId } },
      relations: { user: true },
    });

    if (!userInfo) {
      throw new BadRequestException(
        'User profile is required for recommendation',
      );
    }

    return userInfo;
  }

  async getDailyNutrition(userId: number, date: Date): Promise<DailyNutrition> {
    return (await this.getDailyMealSnapshot(userId, date)).nutrition;
  }

  async getDailyMealSnapshot(
    userId: number,
    date: Date,
  ): Promise<DailyMealSnapshot> {
    // 오늘 먹은 식사 기록을 전부 가져와 누적 칼로리/탄단지를 계산합니다.
    const startOfDay = new Date(date);
    const endOfDay = new Date(date);

    startOfDay.setHours(0, 0, 0, 0);
    endOfDay.setHours(23, 59, 59, 999);

    const meals = await this.mealRepository.find({
      where: {
        date: Between(startOfDay, endOfDay),
        user: { id: userId },
      },
      relations: {
        mealMenus: {
          menu: true,
        },
      },
      order: {
        date: 'DESC',
        id: 'DESC',
      },
    });

    const nutrition = meals.reduce(
      (acc, meal) => {
        meal.mealMenus.forEach((mealMenu) => {
          const quantity = mealMenu.quantity ?? 0;
          const multiplier = getRecordedWeightMultiplier(
            quantity,
            mealMenu.menu.weight,
          );
          acc.calories += (mealMenu.menu.calories ?? 0) * multiplier;
          acc.carbs += getEffectiveCarbs(mealMenu.menu) * multiplier;
          acc.protein += (mealMenu.menu.protein ?? 0) * multiplier;
          acc.fat += getEffectiveFat(mealMenu.menu) * multiplier;
        });
        return acc;
      },
      { calories: 0, carbs: 0, protein: 0, fat: 0 },
    );
    const recentMenuNames = Array.from(
      new Set(
        meals
          .flatMap((meal) =>
            meal.mealMenus.map((mealMenu) => mealMenu.menu?.name?.trim()),
          )
          .filter((name): name is string => !!name),
      ),
    ).slice(0, 5);

    return {
      nutrition,
      recentMenuNames,
    };
  }

  private getRecentRecordDateRange(
    referenceDate = new Date(),
    days = CHAT_RECORD_CONTEXT_DAYS,
  ): {
    start: Date;
    end: Date;
  } {
    const end = new Date(referenceDate);
    end.setHours(23, 59, 59, 999);

    const start = new Date(referenceDate);
    start.setDate(start.getDate() - (days - 1));
    start.setHours(0, 0, 0, 0);

    return { start, end };
  }

  private formatLocalDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');

    return `${year}-${month}-${day}`;
  }

  private getDateOnlyRange(date: string): { start: Date; end: Date } {
    const [year, month, day] = date.split('-').map(Number);
    const start = new Date(year, month - 1, day, 0, 0, 0, 0);

    if (
      !Number.isInteger(year) ||
      !Number.isInteger(month) ||
      !Number.isInteger(day) ||
      start.getFullYear() !== year ||
      start.getMonth() !== month - 1 ||
      start.getDate() !== day
    ) {
      throw new BadRequestException('date must be a valid YYYY-MM-DD date');
    }

    const end = new Date(year, month - 1, day, 23, 59, 59, 999);

    return { start, end };
  }

  async getMealRecordContextForDate(
    userId: number,
    date: string,
  ): Promise<RecentMealRecordContextItem[]> {
    const { start, end } = this.getDateOnlyRange(date);
    const meals = await this.mealRepository.find({
      where: {
        user: { id: userId },
        date: Between(start, end),
      },
      relations: {
        mealMenus: {
          menu: true,
        },
      },
      order: {
        time: 'ASC',
        id: 'ASC',
      },
    });

    return meals
      .filter((meal) => meal.mealMenus.length > 0)
      .map((meal) => {
        const menus = meal.mealMenus.map((mealMenu) => ({
          name: stripPublicMenuSourcePrefix(mealMenu.menu.name),
          quantity: roundToOneDecimal(mealMenu.quantity ?? 0),
          quantity_unit: mealMenu.menu.unit === 1 ? 'ml' : 'g',
          input_mode: mealMenu.menu_input_mode,
          input_mode_label:
            mealMenu.menu_input_mode === 1 ? '중량 탭' : '단위 탭',
          consumed_nutrition: this.calculateRecordedMenuNutrition(
            mealMenu.menu,
            mealMenu.quantity ?? 0,
          ),
        }));

        return {
          date,
          meal_time: meal.time,
          meal_time_label: this.mealTimeLabelMap[meal.time] ?? '기타',
          menus,
          nutrition_totals: this.sumRecentMealNutrition(
            menus.map((menu) => menu.consumed_nutrition),
          ),
        };
      });
  }

  async getRecentMealRecordContext(
    userId: number,
    days = CHAT_RECORD_CONTEXT_DAYS,
  ): Promise<RecentMealRecordContextItem[]> {
    const { start, end } = this.getRecentRecordDateRange(new Date(), days);
    const meals = await this.mealRepository.find({
      where: {
        user: { id: userId },
        date: Between(start, end),
      },
      relations: {
        mealMenus: {
          menu: true,
        },
      },
      order: {
        date: 'ASC',
        time: 'ASC',
        id: 'ASC',
      },
    });

    return meals.map((meal) => {
      const menus = meal.mealMenus.map((mealMenu) => ({
        name: stripPublicMenuSourcePrefix(mealMenu.menu.name),
        quantity: roundToOneDecimal(mealMenu.quantity ?? 0),
        quantity_unit: mealMenu.menu.unit === 1 ? 'ml' : 'g',
        input_mode: mealMenu.menu_input_mode,
        input_mode_label:
          mealMenu.menu_input_mode === 1 ? '중량 탭' : '단위 탭',
        consumed_nutrition: this.calculateRecordedMenuNutrition(
          mealMenu.menu,
          mealMenu.quantity ?? 0,
        ),
      }));

      return {
        date: this.formatLocalDate(new Date(meal.date)),
        meal_time: meal.time,
        meal_time_label: this.mealTimeLabelMap[meal.time] ?? '기타',
        menus,
        nutrition_totals: this.sumRecentMealNutrition(
          menus.map((menu) => menu.consumed_nutrition),
        ),
      };
    });
  }

  private calculateRecordedMenuNutrition(
    menu: MenuEntity,
    quantity: number,
  ): RecentMealNutritionContext {
    const multiplier = getRecordedWeightMultiplier(quantity, menu.weight);

    return {
      calories: roundToOneDecimal(Number(menu.calories ?? 0) * multiplier),
      carbs: roundToOneDecimal(getEffectiveCarbs(menu) * multiplier),
      protein: roundToOneDecimal(Number(menu.protein ?? 0) * multiplier),
      fat: roundToOneDecimal(getEffectiveFat(menu) * multiplier),
      sugars: roundToOneDecimal(Number(menu.sugars ?? 0) * multiplier),
      dietary_fiber: roundToOneDecimal(
        Number(menu.dietary_fiber ?? 0) * multiplier,
      ),
      sodium: roundToOneDecimal(Number(menu.sodium ?? 0) * multiplier),
    };
  }

  sumRecentMealNutrition(
    items: RecentMealNutritionContext[],
  ): RecentMealNutritionContext {
    const totals = items.reduce(
      (sum, item) => ({
        calories: sum.calories + item.calories,
        carbs: sum.carbs + item.carbs,
        protein: sum.protein + item.protein,
        fat: sum.fat + item.fat,
        sugars: sum.sugars + item.sugars,
        dietary_fiber: sum.dietary_fiber + item.dietary_fiber,
        sodium: sum.sodium + item.sodium,
      }),
      {
        calories: 0,
        carbs: 0,
        protein: 0,
        fat: 0,
        sugars: 0,
        dietary_fiber: 0,
        sodium: 0,
      },
    );

    return Object.fromEntries(
      Object.entries(totals).map(([key, value]) => [
        key,
        roundToOneDecimal(value),
      ]),
    ) as RecentMealNutritionContext;
  }

  async getRecentWorkoutRecordContext(
    userId: number,
    days = CHAT_RECORD_CONTEXT_DAYS,
  ): Promise<RecentWorkoutRecordContextItem[]> {
    const { start, end } = this.getRecentRecordDateRange(new Date(), days);
    const records = await this.workoutRecordRepository.find({
      where: {
        user: { id: userId },
        date: Between(this.formatLocalDate(start), this.formatLocalDate(end)),
      },
      relations: {
        workout: true,
        setList: true,
      },
      order: {
        date: 'ASC',
        id: 'ASC',
      },
    });

    return records.map((record) => ({
      date: record.date,
      workout_name: record.workout.name,
      workout_type: record.workout_type,
      duration_minutes: roundToOneDecimal(record.workout_duration),
      burned_calories: roundToOneDecimal(record.burned_calories),
      intensity: record.intensity,
      sets: [...(record.setList ?? [])]
        .sort((left, right) => left.set_order - right.set_order)
        .map((set) => ({
          order: set.set_order,
          weight: roundToOneDecimal(set.weight),
          reps: set.reps,
        })),
    }));
  }

  async getBurnedCaloriesForDate(
    userId: number,
    date: string,
  ): Promise<number> {
    this.getDateOnlyRange(date);
    const records = await this.workoutRecordRepository.find({
      where: {
        user: { id: userId },
        date,
      },
    });

    return roundToOneDecimal(
      records.reduce(
        (total, record) => total + Number(record.burned_calories ?? 0),
        0,
      ),
    );
  }

  async getRecentWeightRecordContext(
    userId: number,
    days = CHAT_WEIGHT_CONTEXT_DAYS,
  ): Promise<RecentWeightRecordContextItem[]> {
    const { start, end } = this.getRecentRecordDateRange(new Date(), days);
    const records = await this.weightStepsRepository.find({
      where: {
        user: { id: userId },
        date: Between(start, end),
        weight: Not(IsNull()),
      },
      order: {
        date: 'ASC',
        id: 'ASC',
      },
    });

    return records.map((record) => ({
      date: this.formatLocalDate(new Date(record.date)),
      weight_kg: roundToOneDecimal(record.weight),
    }));
  }

  async getRecentStepRecordContext(
    userId: number,
    days = CHAT_STEPS_CONTEXT_DAYS,
  ): Promise<RecentStepRecordContextItem[]> {
    const { start, end } = this.getRecentRecordDateRange(new Date(), days);
    const records = await this.weightStepsRepository.find({
      where: {
        user: { id: userId },
        date: Between(start, end),
        steps: Not(IsNull()),
      },
      order: {
        date: 'ASC',
        id: 'ASC',
      },
    });

    return records.map((record) => ({
      date: this.formatLocalDate(new Date(record.date)),
      steps: roundToOneDecimal(record.steps),
    }));
  }

  async getRecentWaterIntakeContext(
    userId: number,
    days = CHAT_RECORD_CONTEXT_DAYS,
  ): Promise<RecentWaterIntakeContextItem[]> {
    const { start, end } = this.getRecentRecordDateRange(new Date(), days);
    const records = await this.waterIntakeRepository.find({
      where: {
        user: { id: userId },
        date: Between(this.formatLocalDate(start), this.formatLocalDate(end)),
      },
      order: {
        date: 'ASC',
        id: 'ASC',
      },
    });

    return records.map((record) => ({
      date: record.date,
      amount_ml: Number(record.amountMl),
    }));
  }

  estimateStepBurnedCalories(steps: number, weightKg: number): number {
    const normalizedSteps = Number(steps);
    const normalizedWeightKg = Number(weightKg);

    if (
      !Number.isFinite(normalizedSteps) ||
      normalizedSteps <= 0 ||
      !Number.isFinite(normalizedWeightKg) ||
      normalizedWeightKg <= 0
    ) {
      return 0;
    }

    return roundToOneDecimal(normalizedSteps * normalizedWeightKg * 0.0005);
  }
}
