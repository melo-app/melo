import { ChatService } from './chat.service';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatUserRecordReader } from './chat-user-record-reader';
import { FakeGeminiClient } from '../gemini/fake-gemini.client';
import { GeminiGenerateRequest } from '../gemini/gemini-client';

// 일반 채팅(callGeminiText)이 Gemini에 보내는 요청 전체(시스템 지시문·과거 대화·생성 설정)를 고정한다.
// 프롬프트 문자열이 한 글자라도 바뀌면 스냅샷이 깨진다(#42: 조립부를 순수 함수 파일로 옮기기 전에 작성).

// 2026-08-28 15:30:00 KST(금요일)
const NOW = new Date('2026-08-28T06:30:00.000Z');

const nutrition = (calories: number) => ({
  calories,
  carbs: calories / 10,
  protein: calories / 20,
  fat: calories / 40,
  sugars: 1.25,
  dietary_fiber: 0.5,
  sodium: 100,
});

const fullContext = {
  messages: [
    {
      created_at: '2026-08-27T22:30:00+09:00',
      user_input: '어제 저녁 뭐 먹었지?',
      chat_category: 'general',
      intro_message: '닭가슴살 샐러드 기록이 있어.',
      image_summary: null,
      recommended_menu_names: [],
      feedback_menu_names: [],
      desired_brand: null,
      desired_category: null,
      meal_time: null,
    },
    {
      // assistant 답변이 없는 메시지는 과거 대화에서 빠진다.
      created_at: '2026-08-27T22:40:00+09:00',
      user_input: '답이 없던 질문',
      chat_category: 'general',
      intro_message: '   ',
      image_summary: null,
      recommended_menu_names: [],
      feedback_menu_names: [],
      desired_brand: null,
      desired_category: null,
      meal_time: null,
    },
  ],
  session_summaries: [
    {
      started_at: '2026-08-20T09:00:00+09:00',
      ended_at: '2026-08-20T10:00:00+09:00',
      summary: '사용자 직접 진술: 저녁에는 밥을 줄이고 싶다고 말함',
    },
  ],
  long_term_profile_traits: '사용자 직접 진술: 매운 음식을 좋아함',
  recent_meal_records_3_days: [
    {
      date: '2026-08-27',
      meal_time: 2,
      meal_time_label: '저녁',
      menus: [
        {
          name: '닭가슴살 샐러드',
          quantity: 250,
          quantity_unit: 'g',
          input_mode: 1,
          input_mode_label: '중량 탭',
          consumed_nutrition: nutrition(320),
        },
      ],
      nutrition_totals: nutrition(320),
    },
    {
      date: '2026-08-28',
      meal_time: 0,
      meal_time_label: '아침',
      menus: [
        {
          name: '현미밥',
          quantity: 210,
          quantity_unit: 'g',
          input_mode: 0,
          input_mode_label: '단위 탭',
          consumed_nutrition: nutrition(310),
        },
      ],
      nutrition_totals: nutrition(310),
    },
    {
      date: '2026-08-28',
      meal_time: 1,
      meal_time_label: '점심',
      menus: [
        {
          name: '비빔밥',
          quantity: 400,
          quantity_unit: 'g',
          input_mode: 0,
          input_mode_label: '단위 탭',
          consumed_nutrition: nutrition(605.55),
        },
      ],
      nutrition_totals: nutrition(605.55),
    },
  ],
  recent_workout_records_3_days: [
    {
      date: '2026-08-28',
      workout_name: '스쿼트',
      workout_type: 'strength',
      duration_minutes: 30,
      burned_calories: 180.04,
      intensity: 1,
      sets: [{ order: 1, weight: 40, reps: 12 }],
    },
    {
      date: '2026-08-28',
      workout_name: '걷기',
      workout_type: 'cardio',
      duration_minutes: 20,
      burned_calories: 90.03,
      intensity: null,
      sets: [],
    },
  ],
  recent_weight_records_7_days: [
    { date: '2026-08-25', weight_kg: 64.8 },
    { date: '2026-08-28', weight_kg: 64.3 },
  ],
  recent_step_records_7_days: [
    { date: '2026-08-27', steps: 10234 },
    { date: '2026-08-28', steps: 0 },
  ],
  recent_water_intake_records_3_days: [{ date: '2026-08-28', amount_ml: 1800 }],
  record_context_days: {
    meals: 3,
    workouts: 5,
    weights: 14,
    steps: 7,
    water: 2,
  },
  previous_user_input: '어제 저녁 뭐 먹었지?',
  previous_category: 'general',
  previous_recommended_menu_names: [],
  previous_feedback_menu_names: [],
  previous_brand: null,
  previous_category_name: null,
  previous_meal_time: null,
};

const emptyContext = {
  messages: [],
  session_summaries: [],
  long_term_profile_traits: null,
  recent_meal_records_3_days: [],
  recent_workout_records_3_days: [],
  recent_weight_records_7_days: [],
  recent_step_records_7_days: [],
  // 물 기록이 없던 옛 문맥(키 없음)과 기록 기간 없음은 기본값으로 처리한다.
  previous_user_input: null,
  previous_category: null,
  previous_recommended_menu_names: [],
  previous_feedback_menu_names: [],
  previous_brand: null,
  previous_category_name: null,
  previous_meal_time: null,
};

const userInfo = {
  gender: 1,
  birthYear: 1995,
  height: 165.5,
  weight: 64.33,
  activity: 2,
  goal: 0,
  target_weight: 58,
  target_calories: 1650,
  target_ratio: [50, 30, 20],
  diet_management_status: 1,
  persona_type: 2,
  eating_out_freq_weekly: 3,
  job_type: 1,
  lunch_location: 2,
};

function createService() {
  const gemini = new FakeGeminiClient();
  const service = Object.create(ChatService.prototype) as any;
  service.chatGeminiCaller = new ChatGeminiCaller(gemini);
  // 합계·걸음 칼로리 계산(sumRecentMealNutrition·estimateStepBurnedCalories)은 실제 provider 코드가 돈다(#48).
  service.chatUserRecordReader = new ChatUserRecordReader(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, gemini };
}

// onAttemptError(함수)는 스냅샷에서 빼고 따로 검사한다.
function withoutCallbacks(request: GeminiGenerateRequest) {
  const { onAttemptError, ...rest } = request;
  return { ...rest, hasOnAttemptError: typeof onAttemptError === 'function' };
}

describe('ChatService.callGeminiText request', () => {
  const savedTimeout = process.env.GEMINI_TEXT_TIMEOUT_MS;
  const savedMaxTokens = process.env.GEMINI_TEXT_MAX_OUTPUT_TOKENS;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    delete process.env.GEMINI_TEXT_TIMEOUT_MS;
    delete process.env.GEMINI_TEXT_MAX_OUTPUT_TOKENS;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    };
    restore('GEMINI_TEXT_TIMEOUT_MS', savedTimeout);
    restore('GEMINI_TEXT_MAX_OUTPUT_TOKENS', savedMaxTokens);
  });

  it('builds the full chat prompt with records, memory, request context and the record boundary', async () => {
    const { service, gemini } = createService();
    gemini.respondText('답변');

    await expect(
      service.callGeminiText(
        '오늘 저녁 뭐 먹을까?',
        fullContext,
        userInfo,
        '현재 요청 추가 맥락 예시',
        true,
      ),
    ).resolves.toBe('답변');

    expect(gemini.requests).toHaveLength(1);
    expect(withoutCallbacks(gemini.requests[0])).toMatchSnapshot();
  });

  it('builds the minimal chat prompt without optional sections', async () => {
    const { service, gemini } = createService();
    gemini.respondText('답변');

    await service.callGeminiText('안녕', emptyContext, {
      ...userInfo,
      goal: 2,
    });

    expect(withoutCallbacks(gemini.requests[0])).toMatchSnapshot();
  });

  it('uses the timeout and max output token env values within their bounds', async () => {
    const { service, gemini } = createService();
    process.env.GEMINI_TEXT_TIMEOUT_MS = '999999';
    process.env.GEMINI_TEXT_MAX_OUTPUT_TOKENS = '50.7';
    gemini.respondText('답변');

    await service.callGeminiText('안녕', emptyContext, userInfo);

    expect(gemini.requests[0].timeoutMs).toBe(120000);
    expect(gemini.requests[0].generationConfig).toEqual({
      temperature: 0.7,
      responseMimeType: 'text/plain',
      maxOutputTokens: 128,
    });
  });

  it('logs failed attempts with the pure-chat context labels', async () => {
    const { service, gemini } = createService();
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    gemini.respondText('답변');

    await service.callGeminiText('안녕', emptyContext, userInfo);
    const { onAttemptError } = gemini.requests[0];
    onAttemptError?.({ response: { status: 503 } }, { index: 0, model: 'a' });
    onAttemptError?.({ code: 'ETIMEDOUT' }, { index: 1, model: 'b' });

    expect(consoleError.mock.calls.map(([, log]) => log.context)).toEqual([
      'pure-chat',
      'pure-chat-fallback:b',
    ]);
    expect(consoleError.mock.calls[0][1].httpStatus).toBe(503);
  });
});
