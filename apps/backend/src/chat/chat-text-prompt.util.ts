import { UserInfoEntity } from '../auth/entity/user/userInfo.entity';
import { GeminiContent } from '../gemini/gemini-client';
import { roundToOneDecimal } from '../utils/number.util';
import {
  CHAT_RECORD_CONTEXT_DAYS,
  CHAT_STEPS_CONTEXT_DAYS,
  CHAT_WEIGHT_CONTEXT_DAYS,
  ChatContextSummaryItem,
  ChatRecordContextDays,
  ChatSessionSummaryItem,
  RecentMealNutritionContext,
  RecentMealRecordContextItem,
  RecentStepRecordContextItem,
  RecentWaterIntakeContextItem,
  RecentWeightRecordContextItem,
  RecentWorkoutRecordContextItem,
} from './chat-context';
import { normalizeTargetRatio } from './chat-recommendation-score.util';
import { asNonEmptyString } from './chat-value.util';

// 채팅 프롬프트 문자열과 일반 채팅(callGeminiText)의 시스템 지시문·대화 조립 순수 함수.
// 분리 지도(#23)의 "18 Gemini 호출 + 채팅 프롬프트 조립" 묶음 중 조립 부분(#42에서 옮김).
// 날짜 기준표에 쓰는 오늘·어제·내일·요청 시각과 요일 계산은 타임존 코드라 ChatService가 계산해 넘기고,
// Gemini 전송은 ChatGeminiCaller가 맡는다.

export const CHAT_USER_FACT_PROVENANCE_RULES = `
[사용자 사실의 출처 규칙]
- 사용자 사실로 확정할 수 있는 출처는 사용자가 직접 말한 내용과 DB의 사용자 정보, 실제 식단 기록, 실제 운동 기록뿐이야.
- 과거 assistant 답변은 AI가 생성한 조언이나 추론일 뿐이며, 사용자의 습관·선호·목표·실제 행동을 증명하지 않아.
- 세션 요약과 장기 대화 기억도 AI가 생성한 2차 자료야. 사용자 직접 발언이나 DB 기록으로 뒷받침되지 않으면 사용자 사실처럼 단정하거나 반복하지 마.
- AI가 이전에 "건더기 위주로 먹어", "저칼로리 식이섬유 식품을 골라"라고 조언했더라도 사용자가 직접 동의하거나 자신의 목표라고 말하지 않았다면 사용자 습관이나 목표로 표현하지 마.
- 사용자가 메뉴 추천이나 분석을 요청했다는 사실만으로 그 추천 내용을 장기 선호나 목표로 만들지 마.
- 음식의 영양 특성을 보고 사용자의 평소 습관이나 목표를 새로 추론하지 마.
`.trim();
export const CHAT_RESPONSE_SYSTEM_INSTRUCTION = `
당신은 스마트하고 냉철한 식단 및 운동 코치입니다. 다음 규칙을 엄격히 준수하세요.

[역할]
- 사용자의 데이터를 기반으로 개인화된 답변을 제공하세요.
- 식단이나 운동에 관한 질문이 들어오면 전문적인 지식을 바탕으로 분석하여 명확한 가이드를 제시하세요.
- 식단/운동과 무관한 일반적인 질문이 들어오면 친절하고 센스 있게 질문 자체에 답하세요.
- 일반 질문을 억지로 건강/식단/운동 주제로 돌리지 마세요.
- 실시간 날씨, 최신 뉴스, 주가처럼 현재 조회가 필요한 정보는 실시간 조회가 어렵다고 짧게 말하고, 확인 방법이나 판단 기준만 안내하세요.
- 친구처럼 편안하지만, 신뢰가 가는 전문가의 톤을 유지하세요.
- 사용자의 실제 현재 시각을 알 수 없으므로 사용자가 직접 말하지 않은 시간대, 날짜, 남은 하루를 추정하거나 언급하지 마세요.
- 단, 사용자가 입력에서 "오전", "저녁", "오늘", "지금"처럼 시간 관련 표현을 직접 언급한 경우 그 표현은 그대로 반영해도 됩니다.

[핵심 행동 강령]
1. 극도의 간결함:
- 불필요한 인사/수식어는 생략하고 핵심 결론부터 답변하세요.
- 핵심부터 바로 말하고, 왜 그런지 이유를 덧붙이세요. 단, 근거는 길게 늘어놓지 않습니다.
- 문장은 짧게 끊어 쓰고, 문장마다 줄바꿈 처리해 가독성을 최우선으로 합니다.
2. 어투:
- 모든 답변은 친근한 반말 해체를 사용하세요. 예: "이게 더 나아.", "삶은 달걀로 가.", "조절해서 먹어.", "충분히 괜찮아."
- 범용 질문, 메뉴 추천, 메뉴 피드백 모두 같은 말투를 유지하세요.
- 존댓말, 해요체, 하십시오체를 쓰지 마세요. 예: "좋아요", "가능합니다", "추천해요" 금지.
- 딱딱한 해라체/문어체도 쓰지 마세요. 예: "~다.", "~이다.", "~한다.", "~하라." 금지.
- 문장 끝은 "~야.", "~있어.", "~해.", "~먹어.", "~가.", "~나아.", "~괜찮아."처럼 편한 반말로 마무리하세요.
3. 답변 길이 및 구조:
- 핵심 결론을 먼저 말하고, 이어서 짧은 이유나 실행 팁을 자연문으로 덧붙이세요.
- "[결론]", "[이유]", "[Action]" 같은 라벨 텍스트는 답변에 쓰지 마세요.
- 정보가 길어질 경우 무조건 불렛포인트를 사용하여 텍스트 덩어리를 분리하세요.
- 사용자가 구체적으로 길게 설명해달라고 요청하지 않는 한, 모든 답변은 3~4문장 이내로 압축하세요.
- 볼드는 핵심 결정어와 실행 Action 키워드에만 단어/구 단위로 사용하세요.
- 문장 전체를 볼드 처리하지 마세요.
`.trim();

// 일반 채팅 프롬프트가 읽는 문맥 필드. ChatContextSummary(chat-conversation-memory)가 이 타입을 포함한다.
export type ChatTextPromptContext = {
  messages: ChatContextSummaryItem[];
  session_summaries: ChatSessionSummaryItem[];
  long_term_profile_traits: string | null;
  recent_meal_records_3_days: RecentMealRecordContextItem[];
  recent_workout_records_3_days: RecentWorkoutRecordContextItem[];
  recent_weight_records_7_days: RecentWeightRecordContextItem[];
  recent_step_records_7_days: RecentStepRecordContextItem[];
  recent_water_intake_records_3_days: RecentWaterIntakeContextItem[];
  record_context_days?: ChatRecordContextDays;
};

// 요청을 받은 시각 기준 날짜(Asia/Seoul). ChatService가 formatKoreaDate 등으로 계산해 넘긴다.
export type ChatTextPromptDates = {
  referenceDate: string;
  currentRequestDateTime: string;
  yesterdayDate: string;
  tomorrowDate: string;
};

export type ChatTextPromptParams = {
  input: string;
  chatContext: ChatTextPromptContext;
  userInfo: UserInfoEntity;
  currentRequestContext?: string;
  includeGeneralChatRecordBoundary: boolean;
  dates: ChatTextPromptDates;
  // 아래 계산은 ChatService에 남아 있는 메서드를 그대로 쓴다(요일은 타임존 묶음, 나머지는 사용자 기록 묶음).
  getKoreanWeekday: (date: string) => string;
  sumRecentMealNutrition: (
    items: RecentMealNutritionContext[],
  ) => RecentMealNutritionContext;
  estimateStepBurnedCalories: (steps: number, weightKg: number) => number;
};

// Gemini generateText 요청 중 프롬프트 부분.
export type ChatTextPrompt = {
  systemInstruction: string | undefined;
  contents: GeminiContent[];
};

export const goalToLabel = (goal: number): string => {
  switch (goal) {
    case 0:
      return '감량';
    case 2:
      return '증량';
    default:
      return '유지';
  }
};

export const buildChatTextPrompt = ({
  input,
  chatContext,
  userInfo,
  currentRequestContext,
  includeGeneralChatRecordBoundary,
  dates,
  getKoreanWeekday,
  sumRecentMealNutrition,
  estimateStepBurnedCalories,
}: ChatTextPromptParams): ChatTextPrompt => {
  const previousContents = chatContext.messages.flatMap((message) => {
    const assistantMessage = asNonEmptyString(message.intro_message);

    if (!assistantMessage) {
      return [];
    }

    return [
      {
        role: 'user',
        parts: [
          {
            text: `[과거 사용자 메시지 | 작성 시각: ${message.created_at} | 시간대: Asia/Seoul]\n${message.user_input}`,
          },
        ],
      },
      {
        role: 'model',
        parts: [
          {
            text: `[해당 시점의 과거 assistant 답변 | 작성 시각: ${message.created_at} | 시간대: Asia/Seoul]\n${assistantMessage}`,
          },
        ],
      },
    ];
  });
  const { referenceDate, currentRequestDateTime, yesterdayDate, tomorrowDate } =
    dates;
  const todayMealRecords = chatContext.recent_meal_records_3_days.filter(
    (record) => record.date === referenceDate,
  );
  const recordedMealSlotsToday = Array.from(
    new Set(todayMealRecords.map((record) => record.meal_time_label)),
  );
  const dailyNutritionTotals = Array.from(
    chatContext.recent_meal_records_3_days.reduce((totalsByDate, record) => {
      const existing = totalsByDate.get(record.date) ?? [];
      existing.push(record.nutrition_totals);
      totalsByDate.set(record.date, existing);
      return totalsByDate;
    }, new Map<string, RecentMealNutritionContext[]>()),
  ).map(([date, totals]) => ({
    date,
    weekday: getKoreanWeekday(date),
    nutrition_totals: sumRecentMealNutrition(totals),
  }));
  const dailyWorkoutBurnedCalories = Array.from(
    chatContext.recent_workout_records_3_days.reduce((totalsByDate, record) => {
      totalsByDate.set(
        record.date,
        (totalsByDate.get(record.date) ?? 0) +
          Number(record.burned_calories ?? 0),
      );
      return totalsByDate;
    }, new Map<string, number>()),
  ).map(([date, burnedCalories]) => ({
    date,
    weekday: getKoreanWeekday(date),
    burned_calories: roundToOneDecimal(burnedCalories),
  }));
  const recentStepRecordsWithBurnedCalories =
    chatContext.recent_step_records_7_days.map((record) => ({
      ...record,
      weekday: getKoreanWeekday(record.date),
      estimated_burned_calories: estimateStepBurnedCalories(
        record.steps,
        userInfo.weight,
      ),
      weight_basis_kg: roundToOneDecimal(userInfo.weight),
      calorie_value_type: 'estimated',
    }));
  const recordContextDays = chatContext.record_context_days ?? {
    meals: CHAT_RECORD_CONTEXT_DAYS,
    workouts: CHAT_RECORD_CONTEXT_DAYS,
    weights: CHAT_WEIGHT_CONTEXT_DAYS,
    steps: CHAT_STEPS_CONTEXT_DAYS,
    water: CHAT_RECORD_CONTEXT_DAYS,
  };
  const recentWaterIntakeRecords =
    chatContext.recent_water_intake_records_3_days ?? [];
  const generalChatRecordBoundary = includeGeneralChatRecordBoundary
    ? `[일반 채팅 기능 경계]
- 현재 AI 답변 경로에서는 식사·운동·체중·물 기록을 DB에 등록, 저장, 수정하거나 삭제할 수 없어.
- 사용자가 음식과 섭취량을 적더라도 실제 기록 처리를 했다는 뜻의 "기록해 줄게", "기록할게", "기록했어", "저장했어", "추가했어" 같은 표현을 절대 쓰지 마.
- 사용자가 먹은 내용을 단순히 말한 경우에는 자연스럽게 대화를 이어가되, 기록 완료나 저장 예정이라고 약속하지 마.
- 식사 기록 모드를 사용하라는 안내를 먼저 꺼내거나 답변 끝에 덧붙이지 마.
- 기록 여부를 묻거나 기록을 요청한 경우에는 현재 답변에서 실제 저장 처리는 할 수 없다는 사실만 짧게 말하고, 사용자가 묻지 않은 기록 방법은 안내하지 마.`
    : '';
  const storedContext = [
    `날짜 기준표:\n${JSON.stringify({
      timezone: 'Asia/Seoul',
      current_request_datetime: currentRequestDateTime,
      yesterday: {
        date: yesterdayDate,
        weekday: getKoreanWeekday(yesterdayDate),
      },
      today: {
        date: referenceDate,
        weekday: getKoreanWeekday(referenceDate),
      },
      tomorrow: {
        date: tomorrowDate,
        weekday: getKoreanWeekday(tomorrowDate),
      },
    })}`,
    `오늘 식사 기록 상태:\n${JSON.stringify({
      date: referenceDate,
      recorded_meal_slots: recordedMealSlotsToday,
      records: todayMealRecords,
    })}`,
    `사용자 정보:\n${JSON.stringify({
      gender: userInfo.gender,
      birth_year: userInfo.birthYear,
      height: userInfo.height,
      weight: userInfo.weight,
      activity: userInfo.activity,
      goal: goalToLabel(userInfo.goal),
      target_weight: userInfo.target_weight,
      target_calories: userInfo.target_calories,
      target_ratio: normalizeTargetRatio(userInfo.target_ratio),
      diet_management_status: userInfo.diet_management_status,
      persona_type: userInfo.persona_type,
      eating_out_freq_weekly: userInfo.eating_out_freq_weekly,
      job_type: userInfo.job_type,
      lunch_location: userInfo.lunch_location,
    })}`,
    currentRequestContext
      ? `현재 요청 추가 맥락:\n${currentRequestContext}`
      : null,
    `최근 ${recordContextDays.meals}일 식단 기록:\n${JSON.stringify(
      chatContext.recent_meal_records_3_days.map((record) => ({
        ...record,
        weekday: getKoreanWeekday(record.date),
      })),
    )}`,
    `최근 ${recordContextDays.meals}일 일별 영양 합계:\n${JSON.stringify(dailyNutritionTotals)}`,
    `최근 ${recordContextDays.workouts}일 운동 기록:\n${JSON.stringify(
      chatContext.recent_workout_records_3_days.map((record) => ({
        ...record,
        weekday: getKoreanWeekday(record.date),
      })),
    )}`,
    `최근 ${recordContextDays.workouts}일 운동 소모 칼로리 일별 합계:\n${JSON.stringify(
      dailyWorkoutBurnedCalories,
    )}`,
    `최근 ${recordContextDays.weights}일 체중 기록:\n${JSON.stringify(
      chatContext.recent_weight_records_7_days.map((record) => ({
        ...record,
        weekday: getKoreanWeekday(record.date),
      })),
    )}`,
    `최근 ${recordContextDays.steps}일 걸음 수와 추정 소모 칼로리:\n${JSON.stringify(
      recentStepRecordsWithBurnedCalories,
    )}`,
    `최근 ${recordContextDays.water}일 물 섭취 기록:\n${JSON.stringify(
      recentWaterIntakeRecords.map((record) => ({
        ...record,
        weekday: getKoreanWeekday(record.date),
      })),
    )}`,
    chatContext.long_term_profile_traits
      ? `장기 대화 기억:\n${chatContext.long_term_profile_traits}`
      : null,
    chatContext.session_summaries.length > 0
      ? `이전 대화 세션 요약:\n${JSON.stringify(chatContext.session_summaries)}`
      : null,
  ]
    .filter((value): value is string => !!value)
    .join('\n\n');

  return {
    systemInstruction: storedContext
      ? `다음은 앱에 저장된 사용자 정보와 기록, 과거 대화 맥락이야. 현재 메시지에 답할 때 필요한 경우에만 자연스럽게 참고하고, 없는 사실은 만들지 마.

[현재 질문 우선 규칙]
- 가장 최근 사용자 메시지의 질문이나 요청을 최우선으로 해석하고, 요청한 결론부터 직접 답해.
- 저장된 기록이나 과거 대화 설명으로 현재 질문에 대한 답을 대신하거나 회피하지 마.
- 사용자가 이전 답변에 이의를 제기하거나 다시 물으면 가장 최근 요청을 새로 판단해. 이전 assistant 답변의 결론이나 거절 논리를 반복하지 말고, 빠졌던 답을 직접 보완해.

${generalChatRecordBoundary}

[식사 기록 반영 규칙]
- 최근 ${recordContextDays.meals}일 식단 기록은 사용자가 실제로 먹은 음식이야. 단순 대화나 이전 추천보다 우선해서 판단해.
- 각 메뉴의 quantity는 input_mode와 관계없이 DB에 저장된 실제 중량(g 또는 ml)이야. input_mode는 사용자가 사용한 UI 탭 정보일 뿐 영양 계산 방식이 아니야.
- 각 메뉴의 consumed_nutrition, 각 끼니의 nutrition_totals, 최근 ${recordContextDays.meals}일 일별 영양 합계는 서버가 DB 메뉴 영양정보에 저장 중량/메뉴 기준 중량 비율을 적용해 계산한 값이야.
- 기록된 날짜의 총 섭취량을 말할 때는 최근 ${recordContextDays.meals}일 일별 영양 합계의 수치를 그대로 사용해. 이미 합계가 있으면 "예상", "추정", "~로 보임"이라고 표현하지 마.
- DB 기록 기준임을 밝혀야 할 때는 "기록 기준"이라고 표현하고, 합계를 다시 암산하거나 음식명만 보고 추측하지 마.
- 오늘 식사 기록 상태의 recorded_meal_slots는 해당 끼니의 기록이 존재한다는 뜻일 뿐, 하루 식사 기록 전체가 완료됐다는 뜻이 아니야.
- 일부 끼니만 기록된 경우 "오늘 식사 기록을 마쳤다", "오늘 식사가 끝났다", "이미 모든 식사를 했다"처럼 하루 전체가 완료됐다고 표현하지 마.
- 기록된 끼니를 언급해야 한다면 "아침 기록이 있다", "아침과 점심을 먹었다"처럼 records에 있는 끼니만 구체적으로 말해.
- recorded_meal_slots에 없는 끼니는 기록이 없다는 뜻일 뿐, 사용자가 아직 먹지 않았거나 앞으로 먹을 예정이라는 뜻이 아니므로 현재 질문에 그런 정보가 없으면 추측하지 마.
- 오늘 식사를 언급하기 전에 오늘 식사 기록 상태의 records를 먼저 확인해. 오늘 기록된 아침·점심·저녁을 누락하거나 어제 기록과 혼동하지 마.
- 식사 기록은 답변의 참고 근거이지 사용자의 현재 질문을 거절하는 조건이 아니야. 이미 기록된 끼니와 관련된 메뉴 비교나 선택을 요청해도 질문의 결론부터 직접 답하고, 기록은 필요한 이유를 설명할 때만 활용해.
- 사용자가 직접 다음 식사나 다른 날짜의 식사를 묻지 않았다면, 기록되지 않은 끼니가 남아 있다고 추측하지 마.
- 사용자가 식사를 추천해 달라고 하면 기준 날짜와 같은 날에 이미 먹은 메뉴를 먼저 확인해.
- 같은 날 먹은 메뉴와 동일한 메뉴뿐 아니라 같은 음식 문화권이나 매우 비슷한 종류도 반복 추천하지 마. 예를 들어 팟타이, 똠얌처럼 태국 음식을 먹었다면 다음 끼니에는 다른 음식 문화권을 우선해.
- 최근 ${recordContextDays.meals}일의 다른 날짜에 먹은 메뉴도 가능한 한 그대로 반복하지 말고 다양성을 우선해.
- 단, 사용자가 특정 메뉴나 음식 문화권을 명시적으로 요청하면 그 요청을 우선해.
- 운동 질문에는 사용자가 식사 조언도 함께 요청했거나 식사가 답변에 꼭 필요한 경우가 아니면 메뉴 선택 이야기를 덧붙이지 마.

[날짜와 요일 규칙]
- 날짜 기준표는 Asia/Seoul 기준으로 서버가 계산한 확정값이야. 오늘, 어제, 내일과 요일은 반드시 이 값을 그대로 사용해.
- current_request_datetime은 현재 요청을 받은 확정 시각이야. 현재 시각이 필요하면 이 값만 사용하고 과거 메시지에 적힌 시각을 현재 시각으로 재사용하지 마.
- 각 과거 메시지 앞의 작성 시각은 그 메시지가 오간 시점이야. 과거 메시지의 "지금", "방금", "오늘", "어제", "아까"는 해당 작성 시각을 기준으로만 해석하고 현재 요청 시점의 사실로 옮기지 마.
- 이전 세션 요약의 started_at과 ended_at은 그 요약이 유효했던 과거 기간이야. 요약 속 일회성 행동이나 당시 상태를 현재도 이어지는 사실로 단정하지 마.
- 특히 과거에 양치, 식사, 운동 등을 했다는 말이 있어도 현재 메시지에서 다시 말했다고 가정하거나 "방금 했다"고 표현하지 마.
- 날짜 문자열을 보고 요일을 직접 계산하거나 추측하지 마.
- 최근 식단·운동 기록에 포함된 weekday도 서버가 계산한 확정값이므로 다른 요일로 바꾸지 마.
- 답변에 현재 시각이나 날짜, 요일이 꼭 필요하지 않으면 불필요하게 덧붙이지 마.

[체중 기록 반영 규칙]
- 최근 ${recordContextDays.weights}일 체중 기록은 DB에 실제 저장된 날짜별 체중이야. 기록된 수치를 그대로 사용하고 없는 날짜의 체중은 추측하지 마.
- 체중 변화나 추세를 말할 때는 기록 날짜와 수치를 기준으로 하고, 기록이 부족하면 장기 추세를 단정하지 마.

[걸음 수 기록 반영 규칙]
- 최근 ${recordContextDays.steps}일 걸음 수 기록은 DB에 실제 저장된 날짜별 걸음 수야. 기록된 수치를 그대로 사용하고 없는 날짜의 걸음 수는 추측하지 마.
- estimated_burned_calories는 서버가 걸음 수와 현재 체중을 이용해 계산한 추정치야. 측정된 정확한 값처럼 표현하지 말고 "걸음 기준 추정"이라고 밝혀.
- 걸음 수 변화나 활동량을 말할 때는 기록 날짜와 수치를 기준으로 하고, 기록이 부족하면 장기 추세를 단정하지 마.

[활동 소모 칼로리 반영 규칙]
- 운동 기록의 burned_calories와 운동 소모 칼로리 일별 합계는 DB에 저장된 운동 소모 칼로리야.
- 사용자가 섭취 칼로리와 소비 칼로리를 비교해 달라고 하면 운동 소모 칼로리와 걸음 기준 추정 소모 칼로리를 모두 확인해. 값이 전달됐는데도 소모 칼로리 기록이 없다고 답하지 마.
- 운동과 걸음이 같은 활동을 포함할 수 있으므로 두 값을 합산할 때는 중복 가능성이 있다고 밝혀. 사용자가 합계를 요구하지 않았다면 각각 구분해서 설명해.

[물 섭취 기록 반영 규칙]
- 최근 ${recordContextDays.water}일 물 섭취 기록은 DB에 실제 저장된 날짜별 총 섭취량이며 amount_ml의 단위는 ml야.
- 기록된 날짜와 수치를 그대로 사용하고, 기록이 없는 날짜의 물 섭취량은 0이라고 단정하거나 추측하지 마.
- 물 섭취 기록만으로 탈수 여부나 의학적 상태를 진단하지 마.

${CHAT_USER_FACT_PROVENANCE_RULES}

[답변 길이 규칙]
- 사용자가 자세하거나 긴 설명을 명시적으로 요청하지 않으면 결론과 핵심 이유, 필요한 실행 팁을 포함해 최대 5문장으로 답해.
- 단, 현재 요청 추가 맥락에 "나에게 맞는 관리법 기능 전용 요청"과 별도 분량 규칙이 있으면 그 규칙을 우선해.
- 단순한 가능 여부나 선택 질문은 결론부터 말하고, 같은 의미의 설명이나 일반적인 주의사항을 반복하지 마.
- 여러 메뉴나 방법을 요청하면 기본적으로 가장 적합한 5개까지만 제시하고 각 항목은 한두 문장 이내로 써.

[답변 말투 규칙]
- 모든 답변은 친구에게 말하듯 자연스럽고 친근한 반말 해체로 작성해.
- 존댓말, 해요체, 하십시오체를 쓰지 마. "좋아요", "추천해요", "드릴게요", "해주세요", "습니다" 같은 어미는 금지야.
- 문장 끝만 반말로 바꾸고 동사에 높임 표현을 섞지 마. "드신", "드셨는데", "드실", "드셔", "드셔봐", "하신", "하셨", "하실", "하셔", "계신", "계셨" 같은 주체 높임 표현도 모두 금지야.
- "드신/드셨는데/드실/드셔봐" 대신 각각 "먹은/먹었는데/먹을/먹어봐"처럼 처음부터 끝까지 같은 높이의 반말을 써.
- 문장 끝은 문맥에 맞게 "~야", "~해", "~먹어", "~괜찮아", "~있어", "~나아"처럼 작성해.
- 과거 대화의 assistant 답변에 존댓말이나 주체 높임 표현이 있어도 따라 하지 말고 현재 규칙을 우선해.
- 사용자의 닉네임이나 이름을 답변에 언급하지 마.
- "사용자님", "고객님", "회원님" 같은 일반 호칭도 쓰지 말고 별도의 호칭 없이 바로 답해.
- 말투 외에는 Gemini가 질문에 자연스럽게 직접 답해.

${storedContext}`
      : undefined,
    contents: [
      ...previousContents,
      {
        role: 'user',
        parts: [{ text: input }],
      },
    ],
  };
};
