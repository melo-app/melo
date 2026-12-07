import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserInfoEntity } from '../auth/entity/user/userInfo.entity';
import { MenstrualCycleEntity } from '../menstrual/entity/menstrual-cycle.entity';
import { roundToOneDecimal } from '../utils/number.util';
import { calculateMifflinStJeorBmr } from '../utils/bmr.util';
import { ChatHistoryEntity } from './entity/chat-history.entity';
import { asNonEmptyString } from './chat-value.util';
import { ChatContextSummary } from './chat-conversation-memory';
import { ChatUserRecordReader } from './chat-user-record-reader';
import {
  addDateOnlyDays,
  formatKoreaDate,
  formatKoreaDateTime,
} from './chat-korea-date.util';

// 개인화 관리·30일 관리 패턴 분석·생리주기 문맥의 단계. 분리 지도(#23)의 "08 개인화 관리·30일 패턴·생리주기" 묶음(#60에서 ChatService에서 옮김).
// 생리주기 관리 문맥(getMenstrualManagementContext와 주기·단계 계산), 이전 개인화 관리 답변 조회,
// 개인화 관리·30일 패턴 분석·채팅 요청 문맥 문자열 조립을 맡는다.
// 진입 흐름(personalizedManagement·managementPatternAnalysis)은 날짜를 계산해 프롬프트를 조립하는 ChatService.callGeminiText를
// 불러야 해서 ChatService에 남아 있고, 이 provider의 단계를 필드로 부른다(#60 결정, #50 결정 1과 같은 방식).
// 타임존 코드는 고치지 않는다(apps/backend/CLAUDE.md). getDateOnlyDifferenceInDays는 이 묶음에서만 써서 본문 그대로 옮겼고(#48 결정),
// ChatService와 함께 쓰는 formatKoreaDate·addDateOnlyDays는 본문 그대로 chat-korea-date.util로 옮겨 import한다(#49 결정).

export const PERSONALIZED_MANAGEMENT_INPUT = '나에게 맞는 관리법을 알려줘';
const PERSONALIZED_MANAGEMENT_PREVIOUS_FEEDBACK_LIMIT = 3;
const DEFAULT_MENSTRUAL_CYCLE_DAYS = 28;
const MIN_NORMAL_MENSTRUAL_CYCLE_DAYS = 14;
const MAX_NORMAL_MENSTRUAL_CYCLE_DAYS = 45;
const MIN_PERSONALIZED_CYCLE_INTERVAL_COUNT = 2;
const MAX_PERSONALIZED_CYCLE_INTERVAL_COUNT = 6;

type MenstrualPhaseDateRange = {
  start_date: string;
  end_date: string;
};

type MenstrualPhaseName = '월경기' | '난포기' | '배란기' | '황체기';

type MenstrualPhaseContext = MenstrualPhaseDateRange & {
  phase: MenstrualPhaseName;
};

type MenstrualCycleManagementContextItem = {
  cycle_number: number;
  recording_status: 'ongoing' | 'completed';
  end_date_confirmed: boolean;
  recorded_menstrual_period: MenstrualPhaseDateRange;
  menstrual_phase: MenstrualPhaseDateRange;
  follicular_phase: MenstrualPhaseDateRange | null;
  ovulation_phase: MenstrualPhaseDateRange | null;
  luteal_phase: MenstrualPhaseDateRange | null;
};

type MenstrualManagementContext = {
  reference_date: string;
  data_available: boolean;
  recorded_cycle_count: number;
  cycle_length_days: number | null;
  cycle_length_source: 'recent_average' | 'default_28_days' | null;
  normal_cycle_intervals_used: number[];
  cycles: MenstrualCycleManagementContextItem[];
  latest_cycle_ongoing: boolean;
  latest_cycle_end_date_confirmed: boolean | null;
  current_phase: MenstrualPhaseContext | null;
  current_phase_starts_today: boolean;
  next_phase: MenstrualPhaseContext | null;
  next_phase_starts_today: boolean;
  next_expected_menstrual_date: string | null;
};

type PreviousPersonalizedManagementFeedback = {
  created_at: string;
  intro_message: string;
};

@Injectable()
export class ChatManagementContextBuilder {
  constructor(
    @InjectRepository(ChatHistoryEntity)
    private readonly chatHistoryRepository: Repository<ChatHistoryEntity>,
    @InjectRepository(MenstrualCycleEntity)
    private readonly menstrualCycleRepository: Repository<MenstrualCycleEntity>,
    private readonly chatUserRecordReader: ChatUserRecordReader,
  ) {}

  buildManagementPatternAnalysisRequestContext(
    chatContext: ChatContextSummary,
    userInfo: UserInfoEntity,
    referenceDate: string,
  ): string {
    const intakeByDate = new Map<string, number>();
    chatContext.recent_meal_records_3_days.forEach((record) => {
      intakeByDate.set(
        record.date,
        (intakeByDate.get(record.date) ?? 0) +
          Number(record.nutrition_totals.calories ?? 0),
      );
    });

    const weightByDate = new Map<string, number>();
    chatContext.recent_weight_records_7_days.forEach((record) => {
      weightByDate.set(record.date, Number(record.weight_kg));
    });

    const stepsByDate = new Map<string, number>();
    chatContext.recent_step_records_7_days.forEach((record) => {
      stepsByDate.set(record.date, Number(record.steps));
    });

    const workoutByDate = new Map<string, number>();
    chatContext.recent_workout_records_3_days.forEach((record) => {
      workoutByDate.set(
        record.date,
        (workoutByDate.get(record.date) ?? 0) +
          Number(record.burned_calories ?? 0),
      );
    });

    const burnedDates = Array.from(
      new Set([...stepsByDate.keys(), ...workoutByDate.keys()]),
    ).sort();
    const burnedCalories = burnedDates.map((date) => {
      const stepsBurned = this.chatUserRecordReader.estimateStepBurnedCalories(
        stepsByDate.get(date) ?? 0,
        userInfo.weight,
      );
      const workoutBurned = roundToOneDecimal(workoutByDate.get(date) ?? 0);
      return {
        date,
        total_burned_calories: roundToOneDecimal(stepsBurned + workoutBurned),
        steps_burned_calories: stepsBurned,
        workout_burned_calories: workoutBurned,
      };
    });
    const burnedByDate = new Map(
      burnedCalories.map((record) => [
        record.date,
        record.total_burned_calories,
      ]),
    );
    const bmr = this.calculateManagementPatternBmr(userInfo, referenceDate);
    const intakeCalories = Array.from(intakeByDate.entries())
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, calories]) => ({
        date,
        intake_calories: roundToOneDecimal(calories),
      }));
    const weights = Array.from(weightByDate.entries())
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, weight]) => ({
        date,
        weight: roundToOneDecimal(weight),
      }));
    const calorieDeficits = intakeCalories.map((record) => ({
      date: record.date,
      calorie_deficit: roundToOneDecimal(
        record.intake_calories - bmr - (burnedByDate.get(record.date) ?? 0),
      ),
    }));

    return `[최근 30일 관리 패턴 분석 요청]
- 조회 기간: ${addDateOnlyDays(referenceDate, -29)} ~ ${referenceDate} (Asia/Seoul, 양 끝 날짜 포함)
- 사용자가 기록하지 않은 날짜는 각 배열에서 생략되어 있어. 누락된 날짜의 값을 0으로 가정하거나 만들어내지 마.
- 칼로리 적자 계산식: 섭취 칼로리 - (기초대사량 + 걸음 소모 칼로리 + 운동 소모 칼로리)
- 칼로리 적자 값이 음수면 섭취량이 위 기준 소모량보다 적다는 뜻이고, 양수면 많다는 뜻이야.
- 걸음 소모 칼로리는 걸음 수 × 사용자 체중(kg) × 0.0005로 추정한 값이므로 확정값처럼 표현하지 마.
- 기록이 있는 날짜와 구체적인 수치를 근거로 섭취·체중·활동·칼로리 적자의 흐름과 반복 패턴을 종합해줘.
- 데이터가 일부만 있으면 존재하는 데이터만 분석하고, 기록이 부족하다는 말로 끝내지 말고 지금 실천할 수 있는 구체적인 관리 방법을 제안해줘.
- 같은 내용을 반복하지 말고 사용자가 이해하기 쉬운 표현을 사용해줘.

분석 데이터:
${JSON.stringify({
  reference_date: referenceDate,
  basal_metabolic_rate: bmr,
  intake_calories: intakeCalories,
  weights,
  burned_calories: burnedCalories,
  calorie_deficits: calorieDeficits,
})}`;
  }

  private calculateManagementPatternBmr(
    userInfo: UserInfoEntity,
    referenceDate: string,
  ): number {
    const referenceYear = Number(referenceDate.slice(0, 4));
    const age = referenceYear - userInfo.birthYear - 1;

    return roundToOneDecimal(
      calculateMifflinStJeorBmr({
        weight: Number(userInfo.weight),
        height: Number(userInfo.height),
        age,
        gender: userInfo.gender,
      }),
    );
  }

  async getRecentPersonalizedManagementFeedback(
    userId: number,
  ): Promise<PreviousPersonalizedManagementFeedback[]> {
    const histories = await this.chatHistoryRepository.find({
      where: {
        user: { id: userId },
        input_text: PERSONALIZED_MANAGEMENT_INPUT,
      },
      order: {
        createdAt: 'DESC',
        id: 'DESC',
      },
      take: PERSONALIZED_MANAGEMENT_PREVIOUS_FEEDBACK_LIMIT,
    });

    return histories.flatMap((history) => {
      const introMessage = asNonEmptyString(
        history.response_payload?.intro_message,
      );

      return introMessage
        ? [
            {
              created_at: formatKoreaDateTime(history.createdAt),
              intro_message: introMessage.slice(0, 2000),
            },
          ]
        : [];
    });
  }

  async getMenstrualManagementContext(
    userId: number,
    referenceDate = formatKoreaDate(new Date()),
  ): Promise<MenstrualManagementContext> {
    const recordedCycles = await this.menstrualCycleRepository.find({
      where: { user: { id: userId } },
      order: { startDate: 'ASC', id: 'ASC' },
    });

    if (recordedCycles.length === 0) {
      return {
        reference_date: referenceDate,
        data_available: false,
        recorded_cycle_count: 0,
        cycle_length_days: null,
        cycle_length_source: null,
        normal_cycle_intervals_used: [],
        cycles: [],
        latest_cycle_ongoing: false,
        latest_cycle_end_date_confirmed: null,
        current_phase: null,
        current_phase_starts_today: false,
        next_phase: null,
        next_phase_starts_today: false,
        next_expected_menstrual_date: null,
      };
    }

    const normalIntervals = recordedCycles
      .slice(1)
      .map((cycle, index) =>
        this.getDateOnlyDifferenceInDays(
          cycle.startDate,
          recordedCycles[index].startDate,
        ),
      )
      .filter(
        (days) =>
          days >= MIN_NORMAL_MENSTRUAL_CYCLE_DAYS &&
          days <= MAX_NORMAL_MENSTRUAL_CYCLE_DAYS,
      )
      .slice(-MAX_PERSONALIZED_CYCLE_INTERVAL_COUNT);
    const hasPersonalizedCycleLength =
      normalIntervals.length >= MIN_PERSONALIZED_CYCLE_INTERVAL_COUNT;
    const cycleLengthDays = hasPersonalizedCycleLength
      ? Math.round(
          normalIntervals.reduce((sum, days) => sum + days, 0) /
            normalIntervals.length,
        )
      : DEFAULT_MENSTRUAL_CYCLE_DAYS;
    const latestRecordedCycleIndex = recordedCycles.length - 1;
    const latestRecordedCycle = recordedCycles[latestRecordedCycleIndex];
    const latestCycleOngoing =
      latestRecordedCycle.isEnd === false ||
      latestRecordedCycle.endDate === referenceDate;
    const cycles = recordedCycles.map((cycle, index) =>
      this.buildMenstrualCycleManagementContextItem(
        cycle.startDate,
        cycle.endDate,
        cycleLengthDays,
        index + 1,
        index === latestRecordedCycleIndex && latestCycleOngoing,
      ),
    );
    const latestCycle = cycles[cycles.length - 1];
    const currentPhase = this.findCurrentMenstrualPhase(
      latestCycle,
      referenceDate,
    );
    const nextPhase = this.findNextMenstrualPhase(latestCycle, referenceDate);

    return {
      reference_date: referenceDate,
      data_available: true,
      recorded_cycle_count: cycles.length,
      cycle_length_days: cycleLengthDays,
      cycle_length_source: hasPersonalizedCycleLength
        ? 'recent_average'
        : 'default_28_days',
      normal_cycle_intervals_used: normalIntervals,
      cycles,
      latest_cycle_ongoing: latestCycleOngoing,
      latest_cycle_end_date_confirmed: !latestCycleOngoing,
      current_phase: currentPhase,
      current_phase_starts_today: currentPhase?.start_date === referenceDate,
      next_phase: nextPhase,
      next_phase_starts_today: nextPhase?.start_date === referenceDate,
      next_expected_menstrual_date: addDateOnlyDays(
        latestCycle.recorded_menstrual_period.start_date,
        cycleLengthDays,
      ),
    };
  }

  private buildMenstrualCycleManagementContextItem(
    startDate: string,
    endDate: string,
    cycleLengthDays: number,
    cycleNumber: number,
    isOngoing = false,
  ): MenstrualCycleManagementContextItem {
    const menstrualDays =
      this.getDateOnlyDifferenceInDays(endDate, startDate) + 1;
    const remainingDays = cycleLengthDays - menstrualDays;
    let follicularPhase: MenstrualPhaseDateRange | null = null;
    let ovulationPhase: MenstrualPhaseDateRange | null = null;
    let lutealPhase: MenstrualPhaseDateRange | null = null;

    if (!isOngoing && remainingDays >= 16) {
      const follicularDays = remainingDays - 16;
      follicularPhase = this.buildPhaseDateRange(
        startDate,
        menstrualDays,
        follicularDays,
      );
      ovulationPhase = this.buildPhaseDateRange(
        startDate,
        menstrualDays + follicularDays,
        3,
      );
      lutealPhase = this.buildPhaseDateRange(
        startDate,
        cycleLengthDays - 13,
        13,
      );
    } else if (!isOngoing && remainingDays > 0) {
      lutealPhase = this.buildPhaseDateRange(
        startDate,
        menstrualDays,
        remainingDays,
      );
    }

    const recordedMenstrualPeriod = {
      start_date: startDate,
      end_date: endDate,
    };

    return {
      cycle_number: cycleNumber,
      recording_status: isOngoing ? 'ongoing' : 'completed',
      end_date_confirmed: !isOngoing,
      recorded_menstrual_period: recordedMenstrualPeriod,
      menstrual_phase: recordedMenstrualPeriod,
      follicular_phase: follicularPhase,
      ovulation_phase: ovulationPhase,
      luteal_phase: lutealPhase,
    };
  }

  private buildPhaseDateRange(
    cycleStartDate: string,
    startOffsetDays: number,
    durationDays: number,
  ): MenstrualPhaseDateRange | null {
    if (durationDays <= 0) {
      return null;
    }

    return {
      start_date: addDateOnlyDays(cycleStartDate, startOffsetDays),
      end_date: addDateOnlyDays(
        cycleStartDate,
        startOffsetDays + durationDays - 1,
      ),
    };
  }

  private findCurrentMenstrualPhase(
    cycle: MenstrualCycleManagementContextItem,
    referenceDate: string,
  ): MenstrualManagementContext['current_phase'] {
    const phases: Array<{
      phase: NonNullable<MenstrualManagementContext['current_phase']>['phase'];
      range: MenstrualPhaseDateRange | null;
    }> = [
      { phase: '월경기', range: cycle.menstrual_phase },
      { phase: '난포기', range: cycle.follicular_phase },
      { phase: '배란기', range: cycle.ovulation_phase },
      { phase: '황체기', range: cycle.luteal_phase },
    ];
    const current = phases.find(
      ({ range }) =>
        range &&
        range.start_date <= referenceDate &&
        referenceDate <= range.end_date,
    );

    return current?.range
      ? {
          phase: current.phase,
          start_date: current.range.start_date,
          end_date: current.range.end_date,
        }
      : null;
  }

  private findNextMenstrualPhase(
    cycle: MenstrualCycleManagementContextItem,
    referenceDate: string,
  ): MenstrualManagementContext['next_phase'] {
    const phases: Array<{
      phase: MenstrualPhaseName;
      range: MenstrualPhaseDateRange | null;
    }> = [
      { phase: '월경기', range: cycle.menstrual_phase },
      { phase: '난포기', range: cycle.follicular_phase },
      { phase: '배란기', range: cycle.ovulation_phase },
      { phase: '황체기', range: cycle.luteal_phase },
    ];
    const next = phases.find(
      ({ range }) => range && range.start_date > referenceDate,
    );

    return next?.range
      ? {
          phase: next.phase,
          start_date: next.range.start_date,
          end_date: next.range.end_date,
        }
      : null;
  }

  private getDateOnlyDifferenceInDays(laterDate: string, earlierDate: string) {
    const later = new Date(`${laterDate}T00:00:00.000Z`).getTime();
    const earlier = new Date(`${earlierDate}T00:00:00.000Z`).getTime();

    return Math.round((later - earlier) / (24 * 60 * 60 * 1000));
  }

  buildPersonalizedManagementRequestContext(
    chatContext: ChatContextSummary,
    menstrualContext: MenstrualManagementContext,
    previousManagementFeedbacks: PreviousPersonalizedManagementFeedback[],
  ): string {
    const referenceDate = menstrualContext.reference_date;
    const previousDate = addDateOnlyDays(referenceDate, -1);
    const buildDailyRecords = (date: string) => ({
      date,
      meals: chatContext.recent_meal_records_3_days.filter(
        (record) => record.date === date,
      ),
      workouts: chatContext.recent_workout_records_3_days.filter(
        (record) => record.date === date,
      ),
      weights: chatContext.recent_weight_records_7_days.filter(
        (record) => record.date === date,
      ),
      steps: chatContext.recent_step_records_7_days.filter(
        (record) => record.date === date,
      ),
    });

    return `나에게 맞는 관리법 기능 전용 요청이야.

데이터 존재 여부:
${JSON.stringify({
  menstrual_cycles: menstrualContext.data_available,
  meals: chatContext.recent_meal_records_3_days.length > 0,
  workouts: chatContext.recent_workout_records_3_days.length > 0,
  weights: chatContext.recent_weight_records_7_days.length > 0,
})}

서버가 서비스 정책에 따라 계산한 월경 주기 정보:
${JSON.stringify(menstrualContext)}

오늘과 어제의 상세 기록 비교:
${JSON.stringify({
  today: buildDailyRecords(referenceDate),
  yesterday: buildDailyRecords(previousDate),
})}

최근에 이 기능으로 제공한 관리 피드백:
${JSON.stringify(previousManagementFeedbacks)}

[개인화 관리법 생성 규칙]
- 제공된 데이터가 없는 경우 절대 추측하거나 만들어내지 마.
- 각 데이터의 존재 여부를 먼저 확인하되, 내부 필드명이나 데이터 점검 과정을 답변에 나열하지 마.
- 데이터가 충분하면 월경 주기, 체중, 식단, 운동 정보를 종합해 현재 시점에 실천할 수 있는 개인화된 피드백을 제공해.
- 일부 데이터만 있으면 존재하는 데이터만 연결해서 피드백해.
- 월경 주기만 있으면 현재 단계에 일반적으로 도움이 될 수 있는 식단과 운동 관리법을 먼저 제공해.
- 식단 기록이 있으면 총칼로리만 말하지 말고 실제 기록된 음식명을 최소 하나 이상 언급하면서 어떤 영양소 섭취에 영향을 줬는지 연결해. 메뉴별 consumed_nutrition은 서버 계산값이므로 그대로 근거로 사용해.
- 운동 기록이 있으면 막연히 활동량만 말하지 말고 실제 운동명, 시간, 강도, 소모 칼로리 중 확인되는 구체 정보를 활용해.
- 체중이나 걸음 수를 언급할 때도 실제 날짜와 수치를 바탕으로 말하고, 장기 추세를 단정하지 마.
- 데이터가 부족하다는 말로 끝내지 말고, 현재 확인되는 기록을 기준으로 실천할 관리법을 먼저 제시한 뒤 식단·운동·체중을 더 기록하면 개인화 수준이 높아진다는 점을 자연스럽게 안내해.
- 최근에 이 기능으로 제공한 관리 피드백이 있으면 같은 단계 설명, 같은 음식·운동 제안, 같은 문장 구성을 거의 그대로 반복하지 마.
- 같은 월경 주기 단계가 이어지더라도 오늘과 어제의 상세 기록 차이를 먼저 찾아 오늘 기록에 맞는 새 초점을 선택해.
- 오늘 기록이 어제와 같거나 새 기록이 부족하면 이전 피드백을 길게 반복하지 말고, 이전에 제시하지 않은 구체적인 실행 방법 하나를 더 깊게 설명해.
- 건강상 꼭 필요한 주의사항을 다시 말해야 한다면 한 문장으로 짧게 상기시키고 나머지는 새로운 피드백으로 구성해.
- 답변은 확인되는 데이터에 맞춰 3~4개 항목으로 구성하고, 각 항목에서 실제 기록과 실행 방법을 1~2문장으로 연결해. 이 기능의 답변은 구체성을 위해 총 6~8문장까지 작성해도 돼.
- current_phase가 null이면 현재 월경 단계를 임의로 정하지 말고, 다음 월경 예상일이 과거라면 날짜가 지났다는 사실만 바탕으로 새 월경 기록이 필요한지 안내해.
- latest_cycle_ongoing이 true이면 recorded_menstrual_period.end_date는 입력 가능한 범위에서 사용자가 마지막으로 기록한 날짜이지 실제 월경 종료일이 아니야.
- latest_cycle_end_date_confirmed가 false이면 "월경 마지막 날", "월경이 끝났다", "내일부터 난포기"처럼 종료나 다음 단계 시작을 단정하지 마. 현재 월경 기록이 진행 중이고 종료일은 아직 확정되지 않았다고 해석해.
- reference_date는 이 요청에서 사용하는 확정된 오늘 날짜야.
- current_phase는 reference_date 당일의 현재 단계이고, next_phase는 그 이후에 시작하는 다음 단계야. next_phase를 현재 단계처럼 표현하지 마.
- "오늘부터"라는 표현은 current_phase_starts_today가 true일 때만 사용해. false이면 현재 단계가 오늘 시작했다고 말하지 마.
- next_phase_starts_today가 false이면 next_phase가 오늘 시작한다고 말하지 말고, 반드시 start_date를 기준으로 미래 시점이라고 표현해.
- 월경 단계와 다음 월경 예상일은 서버가 계산한 값을 그대로 사용하고 직접 다시 계산하거나 다른 날짜로 바꾸지 마.`;
  }

  buildMenstrualChatRequestContext(
    menstrualContext: MenstrualManagementContext,
  ): string {
    return `일반 채팅에 제공되는 사용자의 월경 기록 정보야.

서버가 전체 기록을 기준으로 계산한 주기별 월경기·난포기·배란기·황체기와 다음 월경 예상일:
${JSON.stringify(menstrualContext)}

[월경 기록 활용 규칙]
- cycles에는 기록된 모든 월경 회차가 있고, 각 회차의 menstrual_phase, follicular_phase, ovulation_phase, luteal_phase가 각각 월경기, 난포기, 배란기, 황체기야.
- next_expected_menstrual_date는 서버가 계산한 다음 월경 예상일이므로 날짜를 다시 계산하거나 바꾸지 마.
- 데이터가 없거나 null인 단계는 추측해서 채우지 마.
- latest_cycle_ongoing이 true이거나 latest_cycle_end_date_confirmed가 false이면 마지막 기록일을 실제 월경 종료일로 해석하지 말고, 다음 단계가 시작됐다고 단정하지 마.
- 사용자의 질문과 관련 있을 때만 이 정보를 자연스럽게 활용하고, 관련 없는 질문에 월경 정보를 불필요하게 언급하지 마.`;
  }
}
