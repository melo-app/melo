import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserEntity } from '../auth/entity/user/user.entity';
import { UserInfoEntity } from '../auth/entity/user/userInfo.entity';
import { MenuEntity } from '../home/entity/menu.entity';
import {
  roundNullableToOneDecimal,
  roundToOneDecimal,
} from '../utils/number.util';
import { getRecordedWeightMultiplier } from '../utils/recorded-nutrition.util';
import { stripPublicMenuSourcePrefix } from '../utils/menu-name.util';
import { ChatRecommendResponseDto } from './dto/response-dto/chat-recommend-response-dto';
import { ChatFeedbackResponseDto } from './dto/response-dto/chat-feedback-response-dto';
import { ChatFeedbackMenuResponseDto } from './dto/response-dto/chat-feedback-menu-response-dto';
import { ChatHistoryEntity } from './entity/chat-history.entity';
import { asNonEmptyString, asNullableNumber } from './chat-value.util';
import {
  ParsedChatIntent,
  emptyIntentConditionGroup,
  emptyNutritionConstraints,
  extractBrandKeyword,
  extractCategoryKeyword,
} from './chat-intent.util';
import {
  DailyNutrition,
  MEAL_TIME_SHARE_MAP,
  RecommendationBasis,
  ScoreBreakdown,
  buildRecommendationBasis,
  getEffectiveCarbs,
  getEffectiveFat,
  normalizeTargetRatio,
  scoreMenu,
} from './chat-recommendation-score.util';
import {
  CHAT_RESPONSE_SYSTEM_INSTRUCTION,
  goalToLabel,
} from './chat-text-prompt.util';
import {
  inferMealTimeFromClock,
  resolveTargetDate,
} from './chat-server-clock.util';
import { ChatGeminiCaller, ChatTimingLogger } from './chat-gemini-caller';
import { ChatUserRecordReader } from './chat-user-record-reader';
import {
  ChatContextSummary,
  ChatConversationMemory,
} from './chat-conversation-memory';
import {
  ChatGenericMenuMatcher,
  GenericMenuCandidate,
  GenericMenuCandidatePlan,
  GenericMenuCandidateUserContext,
} from './chat-generic-menu-matcher';
import {
  ChatIntroMessageSource,
  ChatRecommendationPresenter,
} from './chat-recommendation-presenter';
import type { MealFeedbackScoreContext } from './meal-feedback-score.util';

// 식단 피드백 흐름. 분리 지도(#23)의 "07 식단 피드백" 묶음(#67에서 ChatService에서 옮김, 11단계 2/2).
// 메뉴 피드백 응답 조립(buildFeedbackChatResponse: 오늘 섭취량 → 규칙 점수 → Gemini 점수(실패 시 규칙 점수) → 소개문 → 대화 저장),
// 메뉴를 특정하지 못했을 때의 소개문만 있는 응답, Gemini 피드백 후보 계획, 선택 날짜 식사 피드백 요청 문맥을 맡는다.
// 진입·조립 흐름은 ChatService에 남아 이 provider를 필드로 부른다(#67 결정, #50 결정 1과 같은 방식):
// mealFeedback(컨트롤러 진입, ChatService.callGeminiText를 부름), feedback(레거시 파이프라인, 03 buildGenericMenuCandidateUserContext를 부름),
// 09 feedbackFromFoodImage(buildFeedbackChatResponse를 부름). 이 provider는 ChatService를 부르지 않는다.
// 식단 점수 계산(핵심 범위)은 meal-feedback-score.util(#66)에 있고 ChatService.mealFeedback이 부른다.
// 서버 시각 함수는 chat-server-clock.util, 끼니별 칼로리 몫은 MEAL_TIME_SHARE_MAP을 쓴다(#67 결정).
// 프롬프트 문자열은 옮기기 전과 같다.

type FeedbackNutrition = DailyNutrition & {
  sugars: number;
  sodium: number;
  caffeine: number;
  weight: number;
};

type GeminiFeedbackScoreResult = {
  score: number;
  isAppropriate: boolean;
  menuScores: Map<number, { score: number; isAppropriate: boolean }>;
};

// 09 feedbackFromFoodImage(ChatService)도 이 형태로 매칭 결과를 만들어 넘기므로 export한다.
export type ComparisonMenuMatch = {
  inputMenuName: string;
  menu: MenuEntity;
  estimatedQuantity?: number | null;
  estimatedQuantityUnit?: 'g' | 'ml' | null;
  quantityConfidence?: number | null;
};

@Injectable()
export class ChatMealFeedbackBuilder {
  constructor(
    @InjectRepository(ChatHistoryEntity)
    private readonly chatHistoryRepository: Repository<ChatHistoryEntity>,
    private readonly chatGeminiCaller: ChatGeminiCaller,
    private readonly chatUserRecordReader: ChatUserRecordReader,
    private readonly chatConversationMemory: ChatConversationMemory,
    private readonly chatGenericMenuMatcher: ChatGenericMenuMatcher,
    private readonly chatRecommendationPresenter: ChatRecommendationPresenter,
  ) {}

  async buildFeedbackIntroOnlyResponse(params: {
    user: UserEntity;
    input: string;
    introMessage: string;
    timing?: ChatTimingLogger;
    stage: string;
  }): Promise<ChatRecommendResponseDto> {
    const response = new ChatRecommendResponseDto();
    response.chat_category = 'feedback';
    response.intro_message = params.introMessage;

    await this.chatConversationMemory.saveNewChatHistory(
      this.chatHistoryRepository.create({
        input_text: params.input,
        response_payload: response as unknown as Record<string, any>,
        user: params.user,
      }),
    );
    params.timing?.mark(params.stage);

    return response;
  }

  async buildFeedbackChatResponse(params: {
    user: UserEntity;
    userInfo: UserInfoEntity;
    input: string;
    matchedMenus: ComparisonMenuMatch[];
    introMessage: string;
    preparedIntroMessage?: string | null;
    introSource?: ChatIntroMessageSource;
    extractedItems?: unknown[];
    skipHistorySave?: boolean;
    timing?: ChatTimingLogger;
  }): Promise<ChatRecommendResponseDto> {
    const {
      user,
      userInfo,
      input,
      matchedMenus,
      introMessage,
      preparedIntroMessage = null,
      introSource = 'text_feedback',
      extractedItems,
      timing,
    } = params;
    const targetDate = resolveTargetDate();
    const dailyNutrition = await this.chatUserRecordReader.getDailyNutrition(
      user.id,
      targetDate,
    );
    timing?.mark('feedback_daily_nutrition_loaded');
    const mealTime = inferMealTimeFromClock(new Date());
    const rankingBasis = buildRecommendationBasis(
      userInfo,
      dailyNutrition,
      mealTime,
      'regular',
      MEAL_TIME_SHARE_MAP,
    );
    const buildFeedbackPayload = (
      targetMatchedMenus: ComparisonMenuMatch[],
    ) => {
      const combinationNutrition =
        this.sumFeedbackNutrition(targetMatchedMenus);
      const combinationScore = this.scoreFeedbackCombination(
        combinationNutrition,
        userInfo,
        rankingBasis,
      );
      const feedback = new ChatFeedbackResponseDto();

      feedback.menus = targetMatchedMenus.map((match) =>
        this.toFeedbackMenuResponse(
          match.inputMenuName,
          match.menu,
          this.scoreFeedbackCombination(
            this.sumFeedbackNutrition([match]),
            userInfo,
            rankingBasis,
          ),
          match,
        ),
      );
      feedback.total_calories = this.sumFeedbackEstimatedCalories(
        feedback.menus,
      );
      feedback.score = roundToOneDecimal(combinationScore.finalScore);
      feedback.is_appropriate = combinationScore.finalScore >= 65;

      return feedback;
    };

    const applyGeminiFeedbackScore = (
      feedback: ChatFeedbackResponseDto,
      geminiScore: GeminiFeedbackScoreResult,
    ) => {
      feedback.score = roundToOneDecimal(geminiScore.score);
      feedback.is_appropriate = geminiScore.isAppropriate;
      feedback.menus = feedback.menus.map((menu) => {
        const menuScore = geminiScore.menuScores.get(menu.menu_id);
        const score = menuScore?.score ?? geminiScore.score;

        return {
          ...menu,
          score: roundToOneDecimal(score),
          is_appropriate: menuScore?.isAppropriate ?? geminiScore.isAppropriate,
        };
      });
    };

    const validatedMatchedMenus = matchedMenus;
    const feedback = buildFeedbackPayload(validatedMatchedMenus);
    const combinationNutrition = this.sumFeedbackNutrition(
      validatedMatchedMenus,
    );

    try {
      const geminiScore = await this.generateFeedbackScoreWithGemini({
        input,
        userInfo,
        dailyNutrition,
        basis: rankingBasis,
        matchedMenus: validatedMatchedMenus,
        combinationNutrition,
      });

      if (geminiScore) {
        applyGeminiFeedbackScore(feedback, geminiScore);
        timing?.mark('feedback_gemini_score_completed', {
          matchedMenuCount: validatedMatchedMenus.length,
          score: feedback.score,
        });
      } else {
        timing?.mark('feedback_gemini_score_unavailable', {
          matchedMenuCount: validatedMatchedMenus.length,
        });
      }
    } catch (error) {
      this.chatGeminiCaller.logGeminiError('feedback-score', error);
      timing?.mark('feedback_gemini_score_failed', {
        matchedMenuCount: validatedMatchedMenus.length,
      });
    }
    timing?.mark('feedback_score_completed', {
      matchedMenuCount: validatedMatchedMenus.length,
      scoreSource: 'gemini_with_internal_fallback',
    });

    const response = new ChatRecommendResponseDto();
    response.chat_category = 'feedback';
    const generatedIntroMessage =
      preparedIntroMessage ??
      (await this.chatRecommendationPresenter.generateIntroMessageWithGemini({
        source: introSource,
        input,
        userInfo,
        dailyNutrition,
        basis: rankingBasis,
        feedback,
        matchedMenus,
        extractedItems,
        fallback: introMessage,
      }));
    response.intro_message = generatedIntroMessage;
    response.feedback = feedback;
    timing?.mark(
      preparedIntroMessage
        ? 'feedback_gemini_intro_skipped_prepared_intro'
        : 'feedback_gemini_intro_completed',
    );

    if (!params.skipHistorySave) {
      await this.chatConversationMemory.saveNewChatHistory(
        this.chatHistoryRepository.create({
          input_text: input,
          response_payload: response as unknown as Record<string, any>,
          user,
        }),
      );
      timing?.mark('feedback_history_saved');
    }

    return response;
  }

  buildMealFeedbackRequestContext(
    scoreContext: MealFeedbackScoreContext,
  ): string {
    const feedbackContext = {
      selected_date: scoreContext.selected_date,
      total_score: scoreContext.score,
      calorie_intake: {
        consumed_calories: scoreContext.calorie_score.consumed_calories,
        base_target_calories: scoreContext.calorie_score.base_target_calories,
        exercise_burned_calories:
          scoreContext.calorie_score.exercise_burned_calories,
        exercise_calories_reflected_in_target:
          scoreContext.calorie_score.exercise_calories_reflected_in_target,
        adjusted_target_calories:
          scoreContext.calorie_score.adjusted_target_calories,
        difference_rate_percent:
          scoreContext.calorie_score.difference_rate_percent,
      },
      consumed_nutrition: scoreContext.consumed_nutrition,
      nutrition_balance: {
        total_nutrient_calories:
          scoreContext.macro_balance_score.total_macro_calories,
        items: Object.fromEntries(
          Object.entries(scoreContext.macro_balance_score.items).map(
            ([nutrient, item]) => [
              nutrient,
              {
                consumed_grams: item.consumed_grams,
                actual_ratio_percent: item.actual_ratio_percent,
                target_ratio_percent: item.target_ratio_percent,
                difference_percent_points: item.difference_percent_points,
                grade: item.grade,
              },
            ],
          ),
        ),
      },
      recorded_meal_slots: scoreContext.recorded_meal_slots,
      meal_records: scoreContext.meal_records,
    };

    return `선택 날짜 식사 피드백 기능 전용 요청이야.

서버가 DB 식사 기록과 사용자 목표로 확정한 분석 데이터:
${JSON.stringify(feedbackContext)}

[식사 피드백 생성 규칙]
- selected_date의 식사만 분석해. 최근 다른 날짜의 식사 기록이나 과거 대화를 이 날짜의 섭취 내역에 섞지 마.
- total_score는 서비스 정책에 따라 서버가 계산한 사용자 화면용 종합 점수야. 다시 계산하거나 다른 점수로 바꾸지 마.
- 사용자에게는 종합 점수만 알려줘. 내부 배점 구조, 평가 항목별 점수, 각 항목의 만점 또는 점수 계산식을 공개하거나 추측하지 마.
- "칼로리 점수", "영양소 균형 점수", "탄수화물 점수", "단백질 점수", "지방 점수"처럼 종합 점수를 세부 점수로 나누어 표현하지 마.
- 감량 목표라면 adjusted_target_calories는 운동 소모 칼로리를 더하지 않은 base_target_calories와 같아.
- 유지 또는 증량 목표라면 adjusted_target_calories에는 선택 날짜의 exercise_burned_calories가 더해져 있어.
- exercise_calories_reflected_in_target를 확인해서 운동 소모 칼로리의 목표 반영 여부를 정확히 설명하고, 감량 목표에서 운동 칼로리만큼 더 먹어도 된다고 안내하지 마.
- 영양소 실제 비율은 탄수화물과 단백질은 1g당 4kcal, 지방은 1g당 9kcal로 환산한 뒤 세 영양소 열량 합계에서 차지하는 비율이야.
- 사용자에게 보여주는 답변에서는 "매크로"나 영문 필드명 같은 내부 용어를 절대 사용하지 마. 대신 "탄수화물·단백질·지방의 균형" 또는 "영양소 균형"처럼 이해하기 쉬운 한국어로 설명해.
- 당류·식이섬유·나트륨은 종합 점수에 직접 포함되지 않으므로 별도의 영양 조언 근거로만 사용해.
- 어떤 음식이 각 탄수화물·단백질·지방 섭취와 점수에 크게 기여했는지 meal_records의 메뉴별 consumed_nutrition을 근거로 구체적으로 설명해.
- 점수를 제한하는 영양소와 그 원인이 된 기록을 먼저 짚고, 기록된 식사의 구성이나 양을 어떻게 바꾸면 점수를 높일 수 있는지 실행 가능한 방법을 제시해.
- 특정 음식 하나가 점수 전체를 만들었다고 단정하지 말고, 각 음식이 영양소 합계에 기여한 방식으로 설명해.
- 기록에 없는 음식이나 섭취량은 만들지 말고, 앞으로 추가할 음식은 제안이라는 점이 분명하게 드러나게 써.
- 기록된 끼니만 말해. 일부 끼니만 기록됐다면 하루 식사가 끝났거나 기록이 완료됐다고 표현하지 마.
- 정확히 몇 점이 오를지는 추가 섭취량과 최종 기록에 따라 달라지므로 임의의 상승 점수를 약속하지 마.
- 첫 문장에 선택 날짜와 현재 점수를 알려주고, 이어서 점수에 영향을 준 음식과 개선 방법을 4~5개의 짧은 문장이나 불렛으로 정리해.`;
  }

  async generateFeedbackMenuCandidatePlanWithGemini(
    input: string,
    intent: ParsedChatIntent,
    userContext: GenericMenuCandidateUserContext,
    chatContext: ChatContextSummary,
    timing?: ChatTimingLogger,
  ): Promise<GenericMenuCandidatePlan> {
    const prompt = `
메뉴 피드백 요청에 대해, 먼저 사용자에게 보낼 자연스러운 intro_message를 작성하고,
그 intro_message 안에 실제로 언급한 메뉴/음식/브랜드/카테고리 후보만 menu_candidates로 추출해줘.
반드시 JSON만 반환하고 코드펜스는 쓰지 마.

작성 규칙:
- intro_message는 사용자의 입력만 보고 가장 자연스럽다고 느끼는 답변을 먼저 작성해
- intro_message 작성 시 DB 매칭 가능성, 메뉴 카드 노출 가능성, 후보 추출 가능성을 의식하지 마
- 사용자가 먹으려는 음식이나 이미 먹은 음식에 대해 괜찮은지, 어떤 선택이 나은지 짧고 명확하게 답해
- intro_message에는 특정 브랜드명/매장명을 직접 언급하지 마. 브랜드 조건이 있어도 "그 매장에서는", "해당 브랜드에서는"처럼 표현해
- menu_candidates의 brand는 DB 매칭용이므로 사용자 입력이나 intro_message 맥락에서 명확할 때만 넣어도 돼
- 사용자가 "중국집", "분식집", "샤브샤브집"처럼 음식점/업종을 선택지로 말하면, intro_message에서는 업종명만 답하지 말고 실제로 먹을 수 있는 대표 메뉴명으로 바꿔 말해
- 예: "중국집"은 후보명으로 쓰지 말고 상황에 맞게 "짜장면", "짬뽕", "볶음밥" 같은 실제 메뉴로 바꿔
- 음식점/업종 표현은 menu_candidates의 food_name에 넣지 마. 후보 food_name은 사용자가 실제로 기록할 수 있는 음식/메뉴명이어야 해
- 단, 사용자 목표, 오늘 실제 기록된 식사, 남은 섭취 여유는 판단에 적극 반영해
- 사용자의 실제 현재 시각을 알 수 없으니 사용자가 직접 말하지 않은 시간대/날짜/남은 하루를 추정하거나 언급하지 마
- 단, 사용자가 입력에서 시간 관련 표현을 직접 언급한 경우 그 표현은 그대로 반영해도 돼
- target_meal_calories 같은 서비스 내부 계산 기준이나 "이번 끼니 목표 칼로리" 표현은 사용자에게 말하지 마
- intro_message에는 칼로리, 탄수화물 g, 단백질 g, 지방 g, 나트륨 mg, 비율 % 같은 구체적인 영양 수치를 절대 쓰지 마
- 영양 설명이 필요하면 "단백질을 챙기기 좋아", "부담이 적어", "지방이 높은 편이야"처럼 정성적으로만 말해
- menu_candidates는 intro_message 안에 실제로 등장한 특정 메뉴/음식/브랜드/카테고리만 추출해
- intro_message에 메뉴가 명확히 등장하지 않으면 menu_candidates는 빈 배열로 둬
- intro_message에서 직접 말하지 않은 메뉴를 menu_candidates에 새로 만들지 마
- 각 후보는 food_name, original_name, brand, category만 작성해
- original_name은 사용자 입력이나 intro_message에 등장한 원래 표현을 그대로 적어. 원래 표현이 food_name과 같으면 null로 둬
- food_name은 DB 검색에 유리한 대표 메뉴명/제품명으로 정제해서 작성해
- 브랜드명과 제품명이 섞인 가공식품/단백질 음료/프로틴 제품은 사용자가 말한 표현을 그대로 두지 말고, 아는 범위에서 실제 제품명에 가까운 이름으로 정제해
- 예: "더단백 민트초코"처럼 말하면 food_name은 "더단백드링크초코" 또는 "더단백 민트초코 단백질음료"처럼 제품 검색에 유리하게 쓰고, original_name은 "더단백 민트초코"로 둬
- 예: "프로틴 음료", "단백질 쉐이크"처럼 말하면 category는 "단백질 음료" 또는 "음료류"로 둬
- 단, intro_message에 음식점/업종 표현이 등장했다면 menu_candidates에는 그 업종의 대표 메뉴명을 넣어
- 밥, 공기밥, 쌀밥, 빵, 면, 국, 찌개, 과일, 간식처럼 흔한 기본 음식도 사용자가 먹어도 되는지 묻거나 intro_message에서 식사 판단 대상으로 언급했다면 반드시 후보에 포함해
- "밥 반공기", "밥 한 공기", "공기밥 조금"처럼 수량/양 표현이 붙으면 food_name은 대표 음식명으로 정제해서 "밥"처럼 작성해
- brand는 intro_message 또는 사용자 입력에서 명확할 때만 넣어. 불명확하면 null
- category는 명확할 때만 넣어. 불명확하면 null
- 후보는 intro_message에 언급된 순서와 중요도 기준으로 최대 10개
- 아래 사용자 식사 정보는 후보 생성과 답변 개인화를 위한 내부 참고 정보야
- 사용자 식사 정보의 todayLoggedMealSummary와 최근 대화 맥락의 recent_meal_records_3_days만 실제로 기록된 섭취 메뉴야
- 최근 대화 맥락의 recommendation_card_menu_names_not_consumed, feedback_card_menu_names_not_consumed는 이전 답변 카드/후보일 뿐이며 사용자가 먹은 음식으로 간주하지 마
- 단, recent_messages의 discussed_food_names_not_consumed와 previous_discussed_food_names_not_consumed는 실제 섭취 기록은 아니지만 사용자가 "그거", "이거", "거기에", "같이", "반찬 없이", "밥이랑만"처럼 주어를 생략한 후속 질문을 할 때 현재 대화 주제 음식으로 참고해
- 이 대화 주제 음식은 답변 맥락 해석에만 사용하고, 사용자가 먹었다고 단정하지 마
- 사용자가 직접 "먹었어", "먹은 것", "오늘 먹은"처럼 말했거나 todayLoggedMealSummary 또는 recent_meal_records_3_days에 있는 메뉴만 섭취했다고 판단해
- 최근 대화 맥락이 있고 사용자가 "그거", "아까", "다른 거", "말고", "비슷한 거", "방금"처럼 이전 대화를 가리키면 최근 대화의 사용자 입력, assistant_intro, 추천/피드백 메뉴명을 우선 반영해
- 이전 답변을 이어받아 조건을 바꾸는 요청이면, 현재 입력에서 바꾼 조건만 덮어쓰고 나머지 맥락은 유지해

사용자 입력:
${input}

정규화 의도:
${JSON.stringify(intent)}

사용자 식사 정보:
${JSON.stringify(userContext)}

최근 대화 맥락:
${JSON.stringify(this.chatConversationMemory.toLightweightChatContext(chatContext))}

반환 shape:
{
  "intro_message": "string",
  "menu_candidates": [
    {
      "food_name": "싸이버거",
      "original_name": null,
      "brand": "맘스터치",
      "category": "버거"
    }
  ]
}
`.trim();

    const data = await this.chatGeminiCaller.callGeminiJson(prompt, {
      context: 'feedback-menu-candidates',
      systemInstruction: CHAT_RESPONSE_SYSTEM_INSTRUCTION,
    });
    const candidates = Array.isArray(data?.menu_candidates)
      ? data.menu_candidates
      : [];
    const normalizedCandidates = candidates
      .map((candidate) =>
        this.chatGenericMenuMatcher.normalizeGenericMenuCandidate(candidate),
      )
      .filter((candidate): candidate is GenericMenuCandidate => !!candidate)
      .slice(
        0,
        this.chatGenericMenuMatcher.getGeminiGenericMenuCandidateLimit(),
      );

    const introMessage =
      asNonEmptyString(data?.intro_message)?.slice(0, 300) ?? null;
    console.log('[CHAT] Gemini feedback plan', {
      introMessage,
      candidates: normalizedCandidates,
    });
    timing?.mark('gemini_feedback_candidate_names_logged', {
      generatedCount: normalizedCandidates.length,
    });

    return {
      introMessage,
      candidates: normalizedCandidates,
    };
  }

  private buildFeedbackIntent(input: string): ParsedChatIntent {
    return {
      normalized_request: input,
      meal_time: inferMealTimeFromClock(new Date()),
      desired_brand: extractBrandKeyword(input),
      desired_category: extractCategoryKeyword(input),
      nutrition_focus: [],
      amount_preference: 'regular',
      keywords: input
        .split(/\s+/)
        .map((token) => token.replace(/[^\w가-힣]/g, ''))
        .filter((token) => token.length >= 2)
        .slice(0, 6),
      include: emptyIntentConditionGroup(),
      exclude: emptyIntentConditionGroup(),
      nutrition_constraints: emptyNutritionConstraints(),
    };
  }

  private toFeedbackMenuResponse(
    inputMenuName: string,
    menu: MenuEntity,
    score: ScoreBreakdown,
    match?: ComparisonMenuMatch,
  ): ChatFeedbackMenuResponseDto {
    const response = new ChatFeedbackMenuResponseDto();
    const estimatedQuantity = match?.estimatedQuantity;
    const hasEstimatedQuantity =
      estimatedQuantity !== null &&
      estimatedQuantity !== undefined &&
      Number.isFinite(Number(estimatedQuantity)) &&
      Number(estimatedQuantity) > 0 &&
      Number(menu.weight) > 0;
    const estimatedCalories = hasEstimatedQuantity
      ? roundToOneDecimal(
          Number(menu.calories ?? 0) *
            getRecordedWeightMultiplier(
              Number(estimatedQuantity),
              Number(menu.weight),
            ),
        )
      : null;

    response.input_menu_name = inputMenuName;
    response.menu_id = menu.id;
    response.menu_name = stripPublicMenuSourcePrefix(menu.name);
    response.brand = menu.brand ?? null;
    response.unit = menu.unit;
    response.weight = hasEstimatedQuantity
      ? roundToOneDecimal(Number(estimatedQuantity))
      : (roundNullableToOneDecimal(menu.weight) ?? 0);
    response.unit_quantity = menu.unit_quantity;
    response.calories =
      estimatedCalories ?? roundNullableToOneDecimal(menu.calories) ?? 0;
    response.estimated_quantity = hasEstimatedQuantity
      ? roundToOneDecimal(Number(estimatedQuantity))
      : null;
    response.estimated_quantity_unit = match?.estimatedQuantityUnit ?? null;
    response.quantity_confidence = match?.quantityConfidence ?? null;
    response.estimated_calories = estimatedCalories;
    response.score = roundToOneDecimal(score.finalScore);
    response.is_appropriate = score.finalScore >= 65;
    response.data_source = menu.data_source;

    return response;
  }

  private sumFeedbackNutrition(
    matches: ComparisonMenuMatch[],
  ): FeedbackNutrition {
    return matches.reduce(
      (acc, match) => {
        const { menu } = match;
        const multiplier = this.getFeedbackQuantityMultiplier(match);
        acc.calories += Number(menu.calories ?? 0) * multiplier;
        acc.carbs += getEffectiveCarbs(menu) * multiplier;
        acc.protein += Number(menu.protein ?? 0) * multiplier;
        acc.fat += getEffectiveFat(menu) * multiplier;
        acc.sugars += Number(menu.sugars ?? 0) * multiplier;
        acc.sodium += Number(menu.sodium ?? 0) * multiplier;
        acc.caffeine += Number(menu.caffeine ?? 0) * multiplier;
        acc.weight +=
          multiplier === 1
            ? Number(menu.weight ?? 0)
            : Number(match.estimatedQuantity);
        return acc;
      },
      {
        calories: 0,
        carbs: 0,
        protein: 0,
        fat: 0,
        sugars: 0,
        sodium: 0,
        caffeine: 0,
        weight: 0,
      },
    );
  }

  private getFeedbackQuantityMultiplier(match: ComparisonMenuMatch): number {
    const estimatedQuantity = Number(match.estimatedQuantity);
    const referenceWeight = Number(match.menu.weight);

    if (
      !Number.isFinite(estimatedQuantity) ||
      estimatedQuantity <= 0 ||
      !Number.isFinite(referenceWeight) ||
      referenceWeight <= 0
    ) {
      return 1;
    }

    return getRecordedWeightMultiplier(estimatedQuantity, referenceWeight);
  }

  private sumFeedbackEstimatedCalories(
    menus: ChatFeedbackMenuResponseDto[],
  ): number {
    return roundToOneDecimal(
      menus.reduce(
        (sum, menu) => sum + (menu.estimated_calories ?? menu.calories),
        0,
      ),
    );
  }

  private scoreFeedbackCombination(
    nutrition: FeedbackNutrition,
    userInfo: UserInfoEntity,
    basis: RecommendationBasis,
  ): ScoreBreakdown {
    const syntheticMenu = {
      calories: nutrition.calories,
      carbs: nutrition.carbs,
      protein: nutrition.protein,
      fat: nutrition.fat,
      sugars: nutrition.sugars,
      sodium: nutrition.sodium,
      caffeine: nutrition.caffeine,
      weight: nutrition.weight,
    } as MenuEntity;
    const intent = this.buildFeedbackIntent('조합 피드백');

    return scoreMenu(syntheticMenu, intent, userInfo, basis);
  }

  private async generateFeedbackScoreWithGemini(params: {
    input: string;
    userInfo: UserInfoEntity;
    dailyNutrition: DailyNutrition;
    basis: RecommendationBasis;
    matchedMenus: ComparisonMenuMatch[];
    combinationNutrition: FeedbackNutrition;
  }): Promise<GeminiFeedbackScoreResult | null> {
    const menusPayload = params.matchedMenus.map((match, index) => {
      const { inputMenuName, menu } = match;
      const nutrition = this.sumFeedbackNutrition([match]);

      return {
        order: index + 1,
        input_menu_name: inputMenuName,
        menu_id: menu.id,
        menu_name: menu.name,
        display_menu_name: stripPublicMenuSourcePrefix(menu.name),
        brand: menu.brand ?? null,
        category: menu.category ?? null,
        unit: menu.unit,
        weight: roundToOneDecimal(nutrition.weight),
        unit_quantity: menu.unit_quantity,
        calories: roundToOneDecimal(nutrition.calories),
        carbs: roundToOneDecimal(nutrition.carbs),
        protein: roundToOneDecimal(nutrition.protein),
        fat: roundToOneDecimal(nutrition.fat),
        sugars: roundToOneDecimal(nutrition.sugars),
        sodium: roundToOneDecimal(nutrition.sodium),
        caffeine: roundToOneDecimal(nutrition.caffeine),
      };
    });
    const prompt = `
피드백 응답에 사용할 적합도 점수를 한국어가 아닌 JSON object로만 산출해줘.
반드시 JSON만 반환하고 코드펜스는 쓰지 마.

점수 산출 규칙:
- score는 0~100 사이 숫자야.
- is_appropriate는 사용자의 목표와 오늘 실제 식사 기록 기준으로 먹어도 무난한지 여부야.
- 사용자의 목표, 오늘 섭취량, 남은 탄수화물/단백질/지방 여유, 메뉴의 칼로리와 영양 구성을 함께 고려해.
- 단일 메뉴가 아니라 여러 메뉴가 들어오면 전체 조합의 score를 먼저 판단해.
- menus 배열에는 입력으로 받은 모든 menu_id를 빠짐없이 넣고, 각 메뉴별 score와 is_appropriate를 따로 판단해.
- 점수가 높을수록 현재 사용자에게 적합한 선택이야.
- 80~100: 매우 적합, 65~79: 무난함, 45~64: 조절 필요, 0~44: 부담 큼.
- 명백히 위험한 음식이 아니면 0점은 사용하지 마. 일반적으로 현재 목표에 부담이 큰 음식도 최소 20점 이상으로 평가해.
- 점수 산출용 내부 정보이므로 사용자에게 보여줄 문장은 만들지 마.

사용자 입력:
${params.input}

사용자 정보:
${JSON.stringify({
  goal: goalToLabel(params.userInfo.goal),
  weight: roundNullableToOneDecimal(params.userInfo.weight),
  target_weight: roundNullableToOneDecimal(params.userInfo.target_weight),
  target_calories: params.userInfo.target_calories,
  target_ratio: normalizeTargetRatio(params.userInfo.target_ratio),
})}

오늘 실제 섭취량:
${JSON.stringify({
  calories: roundToOneDecimal(params.dailyNutrition.calories),
  carbs: roundToOneDecimal(params.dailyNutrition.carbs),
  protein: roundToOneDecimal(params.dailyNutrition.protein),
  fat: roundToOneDecimal(params.dailyNutrition.fat),
})}

오늘 남은 섭취 여유:
${JSON.stringify({
  calories: roundToOneDecimal(params.basis.remainingCalories),
  carbs: roundToOneDecimal(params.basis.remainingMacros.carbs),
  protein: roundToOneDecimal(params.basis.remainingMacros.protein),
  fat: roundToOneDecimal(params.basis.remainingMacros.fat),
})}

피드백 대상 메뉴:
${JSON.stringify(menusPayload)}

대상 메뉴 전체 합산 영양:
${JSON.stringify({
  calories: roundToOneDecimal(params.combinationNutrition.calories),
  carbs: roundToOneDecimal(params.combinationNutrition.carbs),
  protein: roundToOneDecimal(params.combinationNutrition.protein),
  fat: roundToOneDecimal(params.combinationNutrition.fat),
  sugars: roundToOneDecimal(params.combinationNutrition.sugars),
  sodium: roundToOneDecimal(params.combinationNutrition.sodium),
  caffeine: roundToOneDecimal(params.combinationNutrition.caffeine),
  weight: roundToOneDecimal(params.combinationNutrition.weight),
})}

반환 shape:
{
  "score": 72.5,
  "is_appropriate": true,
  "menus": [
    {
      "menu_id": 123,
      "score": 72.5,
      "is_appropriate": true
    }
  ]
}
`.trim();

    const data = await this.chatGeminiCaller.callGeminiJson(prompt, {
      context: 'feedback-score',
      systemInstruction: CHAT_RESPONSE_SYSTEM_INSTRUCTION,
    });
    const overallScore = this.normalizeGeminiFeedbackScore(data?.score);

    if (overallScore === null) {
      return null;
    }

    const overallIsAppropriate =
      typeof data?.is_appropriate === 'boolean'
        ? data.is_appropriate
        : overallScore >= 65;
    const menuScores = new Map<
      number,
      { score: number; isAppropriate: boolean }
    >();
    const menus = Array.isArray(data?.menus) ? data.menus : [];

    for (const item of menus) {
      const menuId = asNullableNumber(item?.menu_id);
      const score = this.normalizeGeminiFeedbackScore(item?.score);

      if (menuId === null || score === null) {
        continue;
      }

      menuScores.set(menuId, {
        score,
        isAppropriate:
          typeof item?.is_appropriate === 'boolean'
            ? item.is_appropriate
            : score >= 65,
      });
    }

    return {
      score: overallScore,
      isAppropriate: overallIsAppropriate,
      menuScores,
    };
  }

  private normalizeGeminiFeedbackScore(value: unknown): number | null {
    const score = asNullableNumber(value);

    if (score === null) {
      return null;
    }

    return roundToOneDecimal(Math.max(0, Math.min(100, score)));
  }
}
