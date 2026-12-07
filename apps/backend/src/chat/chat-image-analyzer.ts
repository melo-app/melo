import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserEntity } from '../auth/entity/user/user.entity';
import { MenuEntity } from '../home/entity/menu.entity';
import {
  roundNullableToOneDecimal,
  roundToOneDecimal,
} from '../utils/number.util';
import { ChatHistoryEntity } from './entity/chat-history.entity';
import { ChatNutritionLabelMenuRegisterResponseDto } from './dto/response-dto/chat-nutrition-label-menu-register-response-dto';
import { ChatFoodImageRecognizedMenuResponseDto } from './dto/response-dto/chat-food-image-recognized-menu-response-dto';
import { ChatFoodImagePositionResponseDto } from './dto/response-dto/chat-food-image-position-response-dto';
import { NutritionLabelRecognitionResponseDto } from '../home/dto/response-dto/nutrition-label-recognition-response-dto';
import { ChatNutritionLabelMenuRegisterRequestDto } from './dto/request-dto/chat-nutrition-label-menu-register-request-dto';
import {
  canonicalizeMenuSearchName,
  normalizeMenuSearchName,
  stripPublicMenuSourcePrefix,
} from '../utils/menu-name.util';
import {
  SUGAR_ALTERNATIVE_PROMPT_SECTION,
  isGramUnitText,
} from '../utils/nutrition-label.util';
import {
  FOOD_IMAGE_CORE_DETECTION_PROMPT_RULES,
  FOOD_IMAGE_DISH_GROUPING_PROMPT_RULES,
} from '../utils/food-image-recognition.util';
import {
  isRequestCancellationError,
  throwIfRequestAborted,
} from '../utils/request-abort.util';
import { FoodImageMenuMatcher } from '../food-image/food-image-menu-matcher';
import {
  FoodImageMatchPrediction,
  FoodImageMenuCandidate,
  FoodImageMenuMatch,
} from '../food-image/food-image.types';
import {
  asNonEmptyString,
  asNullableNumber,
  firstDefined,
} from './chat-value.util';
import { ParsedChatIntent } from './chat-intent.util';
import {
  FoodImageDimensions,
  FoodImagePosition,
  getImageDimensions,
  normalizeFoodImagePosition,
  roundNormalizedCoordinate,
} from './food-image-geometry.util';
import { ChatGeminiCaller, ChatTimingLogger } from './chat-gemini-caller';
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

// 이미지 흐름(메뉴판·음식 사진·영양성분표)의 단계. 분리 지도(#23)의 "09 이미지 흐름" 묶음(#60에서 ChatService에서 옮김).
// 영양성분표 인식·정규화·대체 소개문, 영양성분표 메뉴 등록(컨트롤러가 바로 부름), 음식 사진 인식·위치 보정,
// 메뉴판 후보 생성 프롬프트(generateMenuBoardCandidatePlanWithGemini)를 맡는다.
// 진입 흐름(recommendFromMenuBoard·feedbackFromFoodImage·feedbackFromNutritionLabel)은 01 추천·07 피드백,
// 타임존 함수를 쓰는 buildGenericMenuCandidateUserContext·callGeminiText를 불러야 해서 ChatService에 남아 있고,
// 이 provider의 단계를 필드로 부른다(#60 결정, #50 결정 1과 같은 방식).
// rematchMenuBoardCandidatesWithGemini는 부르는 곳이 없지만 이동 PR이라 본문 그대로 옮겼다(보관함 후보).

export const FOOD_IMAGE_RECOGNITION_FAILURE_MESSAGES = {
  LOW_IMAGE_QUALITY: 'food image quality is too low',
  FOOD_TOO_SMALL: 'food in image is too small',
  TOO_BLURRY: 'food image is too blurry',
  POOR_LIGHTING: 'food image lighting is too poor',
  FOOD_OCCLUDED: 'food is occluded or cut off',
  NO_FOOD_DETECTED: 'no food detected in image',
  NO_MATCHING_MENU: 'no recognizable menu matched candidates',
} as const;

type NutritionLabelRecognitionValue = {
  unit: number;
  weight: number;
  calories: number;
  carbs: number | null;
  sugars: number | null;
  sugar_alchol: number | null;
  dietary_fiber: number | null;
  protein: number | null;
  fat: number | null;
  sat_fat: number | null;
  trans_fat: number | null;
  un_sat_fat: number | null;
  sodium: number | null;
  caffeine: number | null;
  potassium: number | null;
  cholesterol: number | null;
  alcohol: number | null;
};

type FoodImageRecognitionFailureReason =
  keyof typeof FOOD_IMAGE_RECOGNITION_FAILURE_MESSAGES;

export type MenuRecognitionCandidate = {
  id: number;
  name: string;
  brand: string | null;
  category: string | null;
  unit?: number;
  ownerUserId?: number | null;
  frequentRank?: number;
};

type MenuBoardRecognitionResult = {
  recognizedTexts: string[];
  inferredBrand: string | null;
  inferredCategory: string | null;
};

type FoodImagePrediction = FoodImageMatchPrediction & {
  position: FoodImagePosition;
  estimatedQuantityUnit: 'g' | 'ml' | null;
};

export type RecognizedFoodImageMenu = FoodImageMenuMatch & {
  position: FoodImagePosition;
};

type FoodImageMenuRecognitionResult = {
  introMessage: string | null;
  imageSummary: string | null;
  foods: RecognizedFoodImageMenu[];
};

@Injectable()
export class ChatImageAnalyzer {
  constructor(
    @InjectRepository(ChatHistoryEntity)
    private readonly chatHistoryRepository: Repository<ChatHistoryEntity>,
    @InjectRepository(MenuEntity)
    private readonly menuRepository: Repository<MenuEntity>,
    private readonly chatGeminiCaller: ChatGeminiCaller,
    private readonly chatConversationMemory: ChatConversationMemory,
    private readonly chatGenericMenuMatcher: ChatGenericMenuMatcher,
    private readonly foodImageMenuMatcher: FoodImageMenuMatcher,
  ) {}

  async registerNutritionLabelMenu(
    user: UserEntity,
    dto: ChatNutritionLabelMenuRegisterRequestDto,
  ): Promise<ChatNutritionLabelMenuRegisterResponseDto> {
    const name = asNonEmptyString(dto.name);
    const brand = asNonEmptyString(dto.brand);

    if (!name) {
      throw new BadRequestException('name must not be empty');
    }

    const menu = await this.createNutritionLabelPersonalMenu(
      user,
      name,
      brand,
      {
        unit: dto.unit,
        weight: dto.weight,
        calories: dto.calories,
        carbs: dto.carbs,
        sugars: dto.sugars,
        sugar_alchol: dto.sugar_alchol,
        dietary_fiber: dto.dietary_fiber,
        protein: dto.protein,
        fat: dto.fat,
        sat_fat: dto.sat_fat,
        trans_fat: dto.trans_fat,
        un_sat_fat: dto.un_sat_fat,
        sodium: dto.sodium,
        caffeine: dto.caffeine,
        potassium: dto.potassium,
        cholesterol: dto.cholesterol,
        alcohol: dto.alcohol,
      },
    );

    const response = new ChatNutritionLabelMenuRegisterResponseDto(menu);
    await this.attachNutritionLabelRegisteredMenuToHistory(user, menu);

    return response;
  }

  private async attachNutritionLabelRegisteredMenuToHistory(
    user: UserEntity,
    menu: MenuEntity,
  ): Promise<void> {
    const registeredMenuPayload = {
      menu_id: menu.id,
      menu_name: menu.name,
      brand: menu.brand ?? null,
      registered_nutrition: new NutritionLabelRecognitionResponseDto({
        unit: menu.unit,
        weight: menu.weight,
        calories: menu.calories,
        carbs: menu.carbs,
        sugars: menu.sugars,
        sugar_alchol: menu.sugar_alchol,
        dietary_fiber: menu.dietary_fiber,
        protein: menu.protein,
        fat: menu.fat,
        sat_fat: menu.sat_fat,
        trans_fat: menu.trans_fat,
        un_sat_fat: menu.un_sat_fat,
        sodium: menu.sodium,
        caffeine: menu.caffeine,
        potassium: menu.potassium,
        cholesterol: menu.cholesterol,
        alcohol: menu.alcohol,
      }),
    };
    const recentHistories = await this.chatHistoryRepository.find({
      where: { user: { id: user.id } },
      order: {
        createdAt: 'DESC',
        id: 'DESC',
      },
      take: 20,
    });
    const nutritionLabelHistory = recentHistories.find((history) =>
      this.isNutritionLabelFeedbackHistory(history),
    );

    if (nutritionLabelHistory) {
      nutritionLabelHistory.response_payload = {
        ...nutritionLabelHistory.response_payload,
        registered_menu: registeredMenuPayload,
      };
      await this.chatHistoryRepository.save(nutritionLabelHistory);
      return;
    }

    await this.chatConversationMemory.saveNewChatHistory(
      this.chatHistoryRepository.create({
        input_text: `영양성분표 인식값 기반 개인 메뉴 등록: ${menu.name}`,
        response_payload: {
          chat_category: 'feedback',
          action: 'nutrition_label_menu_registered',
          registered_menu: registeredMenuPayload,
        },
        user,
      }),
    );
  }

  private isNutritionLabelFeedbackHistory(history: ChatHistoryEntity): boolean {
    const payload = history.response_payload;

    return (
      payload?.chat_category === 'feedback' &&
      payload?.recognized_nutrition !== undefined &&
      !payload?.registered_menu
    );
  }

  private async createNutritionLabelPersonalMenu(
    user: UserEntity,
    name: string,
    brand: string | null,
    nutrition: NutritionLabelRecognitionValue,
  ): Promise<MenuEntity> {
    const menu = this.menuRepository.create({
      data_source: 1,
      is_deleted: 0,
      name,
      search_name: normalizeMenuSearchName(name),
      canonical_name: canonicalizeMenuSearchName(name),
      brand,
      category: null,
      unit: nutrition.unit,
      weight: roundToOneDecimal(nutrition.weight),
      unit_quantity: '인분',
      calories: roundToOneDecimal(nutrition.calories),
      carbs: roundNullableToOneDecimal(nutrition.carbs),
      sugars: roundNullableToOneDecimal(nutrition.sugars),
      sugar_alchol: roundNullableToOneDecimal(nutrition.sugar_alchol),
      dietary_fiber: roundNullableToOneDecimal(nutrition.dietary_fiber),
      protein: roundNullableToOneDecimal(nutrition.protein),
      fat: roundNullableToOneDecimal(nutrition.fat),
      sat_fat: roundNullableToOneDecimal(nutrition.sat_fat),
      trans_fat: roundNullableToOneDecimal(nutrition.trans_fat),
      un_sat_fat: roundNullableToOneDecimal(nutrition.un_sat_fat),
      sodium: roundNullableToOneDecimal(nutrition.sodium),
      caffeine: roundNullableToOneDecimal(nutrition.caffeine),
      potassium: roundNullableToOneDecimal(nutrition.potassium),
      cholesterol: roundNullableToOneDecimal(nutrition.cholesterol),
      alcohol: roundNullableToOneDecimal(nutrition.alcohol),
      user,
    });

    return await this.menuRepository.save(menu);
  }

  async recognizeNutritionLabelWithGemini(
    file: Express.Multer.File,
    userContext: GenericMenuCandidateUserContext,
    chatContext: ChatContextSummary,
  ): Promise<{
    introMessage: string | null;
    imageSummary: string | null;
    nutrition: NutritionLabelRecognitionValue;
  }> {
    const prompt = `
영양성분표 사진을 분석해서 사용자에게 보낼 피드백과 인식한 영양성분 값을 JSON으로 반환해.
반드시 JSON object만 반환하고 마크다운, 설명, 코드펜스는 금지.

작성 규칙:
- intro_message는 영양성분표 내용과 사용자 식사 목표/오늘 실제 식사 기록을 보고 가장 자연스럽게 작성해
- intro_message 작성 시 메뉴 카드나 DB 매칭 가능성은 의식하지 마
- 특정 브랜드명/제품명은 직접 언급하지 말고 "이 제품은", "이 구성은"처럼 표현해
- 사용자 식사 정보의 todayLoggedMealSummary와 최근 대화 맥락의 recent_meal_records_3_days만 실제로 기록된 섭취 메뉴야
- 최근 대화 맥락의 recommendation_card_menu_names_not_consumed, feedback_card_menu_names_not_consumed는 이전 답변 카드/후보일 뿐이며 사용자가 먹은 음식으로 간주하지 마
- 이전 대화는 주어가 생략된 후속 질문의 맥락을 이해하는 용도로만 사용해
- 사용자가 직접 말하지 않은 시간대/날짜/남은 하루를 추정하거나 언급하지 마
- 단, 사용자가 입력이나 사진 맥락에서 시간 관련 표현을 직접 언급한 경우 그 표현은 그대로 반영해도 돼
- target_meal_calories 같은 서비스 내부 계산 기준이나 "이번 끼니 목표 칼로리" 표현은 사용자에게 말하지 마
- intro_message에는 영양성분표에서 읽은 정확한 숫자를 길게 나열하지 마
- 숫자 설명이 필요하면 recognized_nutrition에만 담고, intro_message는 "단백질은 괜찮은 편", "나트륨 부담이 있는 편"처럼 정성적으로 말해
- image_summary는 이후 대화에서 원본 사진 없이도 맥락을 이해할 수 있게 1~2문장으로 요약해
- 제품명/음식명과 브랜드명은 자동 등록에 사용하지 않으니 반환하지 마
- 영양성분표에 없는 값은 null로 반환해
- unit은 g 기준이면 0, ml 기준이면 1로 반환해
- weight와 calories는 숫자로 반환해. 1회 제공량 또는 표기 기준량을 우선 사용하고, 중량을 확인할 수 없으면 weight는 0으로 반환해

${SUGAR_ALTERNATIVE_PROMPT_SECTION}

반환 shape:
{
  "intro_message": "단백질은 챙기기 좋지만 나트륨과 지방 부담은 있는 편이야. 오늘 실제 식사 흐름에 맞춰 양을 조절해서 먹어.",
  "image_summary": "영양성분표에는 1회 제공량, 열량, 탄수화물, 단백질, 지방, 나트륨 정보가 표시되어 있어.",
  "nutrition": {
    "unit": 0,
    "weight": 100,
    "calories": 210,
    "carbs": 14,
    "sugars": 5,
    "sugar_alchol": null,
    "dietary_fiber": 3,
    "protein": 24,
    "fat": 7,
    "sat_fat": 1.5,
    "trans_fat": 0,
    "un_sat_fat": null,
    "sodium": 420,
    "caffeine": null,
    "potassium": null,
    "cholesterol": 45,
    "alcohol": null
  }
}

사용자 식사 정보:
${JSON.stringify(userContext, null, 2)}

최근 대화 맥락:
${JSON.stringify(this.chatConversationMemory.toLightweightChatContext(chatContext), null, 2)}
`;

    const data = await this.chatGeminiCaller.callGeminiJsonWithImage(
      prompt,
      file,
    );
    const nutrition = this.normalizeNutritionLabelRecognition(
      data?.nutrition ?? data,
    );

    return {
      introMessage: asNonEmptyString(data?.intro_message),
      imageSummary: asNonEmptyString(data?.image_summary),
      nutrition,
    };
  }

  async recognizeFoodImageMenusWithGemini(
    userId: number,
    file: Express.Multer.File,
    menus: FoodImageMenuCandidate[],
    userContext: GenericMenuCandidateUserContext,
    chatContext: ChatContextSummary,
    timing?: ChatTimingLogger,
  ): Promise<FoodImageMenuRecognitionResult> {
    const prompt = `
음식 사진을 보고, 먼저 사용자에게 보낼 자연스러운 intro_message를 작성하고,
사진 내용을 이후 대화에서 참고할 수 있도록 image_summary로 요약하고,
사진에 실제로 포함된 음식명을 detected_foods로 반환해.

규칙:
- 반드시 JSON object만 반환하고 마크다운, 설명, 코드펜스는 금지
${FOOD_IMAGE_CORE_DETECTION_PROMPT_RULES}
- intro_message는 사진 속 음식과 사용자 식사 피드백 맥락을 보고 가장 자연스럽다고 느끼는 답변을 먼저 작성해
- intro_message 작성 시 DB 매칭 가능성, 메뉴 카드 노출 가능성, 후보 추출 가능성을 의식하지 마
- image_summary는 이후 대화에서 원본 사진 없이도 맥락을 이해할 수 있게 사진 속 음식 구성, 식사 형태, 눈에 띄는 특징을 1~2문장으로 요약해
- image_summary에는 확실히 보이는 내용만 쓰고, 구체적인 영양 수치는 쓰지 마
- intro_message에는 특정 브랜드명/매장명을 직접 언급하지 마. 브랜드 단서가 있어도 "이 구성은", "사진 속 메뉴는"처럼 표현해
- 단, 사용자 목표, 오늘 실제 기록된 식사, 남은 섭취 여유, 이전 채팅 맥락은 판단에 적극 반영해
- 사용자 식사 정보의 todayLoggedMealSummary와 최근 대화 맥락의 recent_meal_records_3_days만 실제로 기록된 섭취 메뉴야
- 최근 대화 맥락의 recommendation_card_menu_names_not_consumed, feedback_card_menu_names_not_consumed는 이전 답변 카드/후보일 뿐이며 사용자가 먹은 음식으로 간주하지 마
- 단, recent_messages의 discussed_food_names_not_consumed와 previous_discussed_food_names_not_consumed는 실제 섭취 기록은 아니지만 사용자가 "그거", "이거", "거기에", "같이", "반찬 없이", "밥이랑만"처럼 주어를 생략한 후속 질문을 할 때 현재 대화 주제 음식으로 참고해
- 이 대화 주제 음식은 답변 맥락 해석에만 사용하고, 사용자가 먹었다고 단정하지 마
- 사용자가 직접 "먹었어", "먹은 것", "오늘 먹은"처럼 말했거나 todayLoggedMealSummary 또는 recent_meal_records_3_days에 있는 메뉴만 섭취했다고 판단해
- 사용자의 실제 현재 시각을 알 수 없으니 사용자가 직접 말하지 않은 시간대/날짜/남은 하루를 추정하거나 언급하지 마
- 단, 사용자가 입력이나 사진/메뉴판 맥락에서 시간 관련 표현을 직접 언급한 경우 그 표현은 그대로 반영해도 돼
- target_meal_calories 같은 서비스 내부 계산 기준이나 "이번 끼니 목표 칼로리" 표현은 사용자에게 말하지 마
- intro_message에는 칼로리, 탄수화물 g, 단백질 g, 지방 g, 나트륨 mg, 비율 % 같은 구체적인 영양 수치를 절대 쓰지 마
- 영양 설명이 필요하면 "단백질을 챙기기 좋아", "부담이 적어", "지방이 높은 편이야"처럼 정성적으로만 말해
- image_summary에 음식명으로 언급한 항목은 가능한 한 detected_foods에도 포함해
${FOOD_IMAGE_DISH_GROUPING_PROMPT_RULES}
- 고기나 채소를 찍어 먹는 흰 결정 형태의 소금이 별도 종지에 보이면 food_name을 "소금"으로 detected_foods에 포함해. 액체 기름장이나 다른 양념장은 소금으로 단정하지 마
- 음식명이 완전히 확정되지 않더라도 사진에서 음식 종류가 충분히 보이면 가장 가까운 일반 음식명으로 반환해
- 사진 속에서 같은 메뉴로 보이는 음식이 여러 개 있어도 detected_foods에는 1개만 반환해
- 같은 메뉴가 여러 개 보이면 가장 선명하거나 대표적인 1개의 위치만 반환해
- food_name에는 제품명과 구분되는 일반 음식명이나 완성 요리명을 넣어. 예: 펩시 콜라 -> food_name은 "콜라", brand는 "펩시"
- 병/캔/포장/로고/라벨에서 브랜드를 확실히 읽을 수 있으면 brand에 넣어. 불확실하면 null로 반환해
- 브랜드가 확실히 보이는 포장식품/음료는 food_name과 brand를 함께 반환해야 DB 매칭이 정확해져
- 포장에 제품명이 선명하게 읽히면 브랜드를 제외한 정확한 제품명을 product_name에 넣어. 예: food_name은 "요거트", product_name은 "요거톡 스타볼"
- 제품명이 불확실하거나 일반 음식이면 product_name은 null로 반환해
- 각 음식이 사진에 보이는 전체 양을 estimated_quantity로 추정해. 고형 음식은 g, 음료·국물처럼 액체는 ml 단위를 사용해
- 소금의 estimated_quantity는 종지에 담긴 전체 양이 아니라 실제로 찍어 먹을 것으로 보이는 섭취량을 g 단위로 보수적으로 추정해
- 같은 음식이 여러 조각 보이면 한 조각이 아니라 사진에 보이는 전체 양을 합산해서 추정해
- 접시, 수저, 포장 용량처럼 크기를 판단할 단서가 있으면 적극 활용하고, 단서가 부족하면 일반적인 1인분 크기를 기준으로 보수적으로 추정해
- quantity_confidence는 음식 양 추정의 신뢰도를 0~1로 반환해. 음식명 인식 confidence와 별도로 판단해
- 각 음식의 position은 이미지 전체 기준 0~1 정규화 중심 좌표로 반환해
- position.x는 음식 중심의 가로 좌표야. 왼쪽 끝이 0, 오른쪽 끝이 1이야
- position.y는 음식 중심의 세로 좌표야. 위쪽 끝이 0, 아래쪽 끝이 1이야
- position은 순위나 줄 번호가 아니라 실제 음식 중심 좌표야
- 음식 중심이 이미지 아래쪽 끝에 붙어있지 않다면 position.y에 1을 쓰지 마
- 사진 문제로 인식이 어렵다면 아래 failure_reason 중 가장 가까운 값을 하나 선택해
- 사진 문제로 실패한 경우 recognition_status는 "failed", detected_foods는 빈 배열로 반환해
- 음식은 보이지만 이름을 특정하기 어렵다면 failure_reason은 "NO_MATCHING_MENU"로 반환해

반환 shape:
{
  "intro_message": "string",
  "image_summary": "사진에는 밥, 국, 김치, 고기 반찬이 함께 보이는 한식 식사 구성이 담겨 있어.",
  "recognition_status": "recognized",
  "failure_reason": null,
  "detected_foods": [
    {
      "food_name": "버거",
      "product_name": "싸이버거",
      "brand": "맘스터치",
      "confidence": 0.86,
      "estimated_quantity": 230,
      "quantity_unit": "g",
      "quantity_confidence": 0.65,
      "position": {
        "x": 0.29,
        "y": 0.45
      }
    }
  ]
}

failure_reason enum:
- LOW_IMAGE_QUALITY: 사진의 해상도/화질이 너무 낮음
- FOOD_TOO_SMALL: 사진에서 음식이 너무 작게 보임
- TOO_BLURRY: 사진이 흔들렸거나 초점이 맞지 않음
- POOR_LIGHTING: 사진이 너무 어둡거나 밝아 음식 구분이 어려움
- FOOD_OCCLUDED: 음식이 가려졌거나 잘려서 판단이 어려움
- NO_FOOD_DETECTED: 사진에서 음식을 찾을 수 없음
- NO_MATCHING_MENU: 음식은 보이지만 후보 메뉴와 매칭할 수 없음

사용자 식사 정보:
${JSON.stringify(userContext)}

이전 채팅 맥락:
${JSON.stringify(this.chatConversationMemory.toLightweightChatContext(chatContext))}
`.trim();

    const data = await this.chatGeminiCaller.callGeminiJsonWithImage(
      prompt,
      file,
    );
    timing?.mark('food_image_gemini_primary_completed');
    this.assertFoodImageRecognizable(data);
    const introMessage =
      asNonEmptyString(data?.intro_message)?.slice(0, 300) ?? null;
    const imageSummary =
      asNonEmptyString(data?.image_summary)?.slice(0, 500) ?? null;
    const imageDimensions = getImageDimensions(file.buffer);
    if (imageDimensions) {
      timing?.mark('food_image_dimensions_detected', imageDimensions);
    }

    const detectedFoods: unknown[] = Array.isArray(data?.detected_foods)
      ? data.detected_foods
      : [];
    let predictions = detectedFoods
      .map((value) => this.normalizeFoodImagePrediction(value, imageDimensions))
      .filter((food): food is FoodImagePrediction => food !== null);
    console.log('[CHAT] food image Gemini detected foods', {
      introMessage,
      imageSummary,
      foods: predictions.map((prediction) => ({
        foodName: prediction.foodName,
        productName: prediction.productName,
        brand: prediction.brand,
        confidence: prediction.confidence,
        position: prediction.position,
        estimatedQuantity: prediction.estimatedQuantity,
        estimatedQuantityUnit: prediction.estimatedQuantityUnit,
        quantityConfidence: prediction.quantityConfidence,
      })),
    });

    if (this.hasSuspiciousFoodImagePositions(predictions)) {
      predictions = await this.repairFoodImagePredictionPositionsWithGemini(
        file,
        predictions,
        imageDimensions,
        timing,
      );
      throwIfRequestAborted();
    }

    timing?.mark('food_image_predictions_normalized', {
      predictionCount: predictions.length,
    });
    const matches = await this.foodImageMenuMatcher.match({
      userId,
      predictions,
      menus,
      requestRematchJson: (rematchPrompt) =>
        this.chatGeminiCaller.callGeminiJsonWithImage(rematchPrompt, file),
      logPrefix: '[CHAT]',
      timing,
    });
    const uniqueRecognizedFoods: RecognizedFoodImageMenu[] = matches.map(
      (match) => ({
        ...match,
        position: predictions[match.foodIndex].position,
      }),
    );

    if (uniqueRecognizedFoods.length === 0) {
      throw new BadRequestException(
        FOOD_IMAGE_RECOGNITION_FAILURE_MESSAGES.NO_MATCHING_MENU,
      );
    }

    return {
      introMessage,
      imageSummary,
      foods: uniqueRecognizedFoods,
    };
  }

  private normalizeFoodImagePrediction(
    value: unknown,
    imageDimensions: FoodImageDimensions | null = null,
  ): FoodImagePrediction | null {
    if (!value || typeof value !== 'object') {
      return null;
    }

    const item = value as Record<string, unknown>;
    const foodName = asNonEmptyString(item.food_name);
    const productName =
      asNonEmptyString(item.product_name)?.slice(0, 160) ?? null;
    const brand = asNonEmptyString(item.brand)?.slice(0, 80) ?? null;
    const rawEstimatedQuantity = asNullableNumber(
      item.estimated_quantity ?? item.quantity,
    );
    const rawQuantityUnit = asNonEmptyString(
      item.quantity_unit ?? item.estimated_quantity_unit,
    )?.toLowerCase();
    const estimatedQuantityUnit =
      rawQuantityUnit === 'g' || rawQuantityUnit === 'ml'
        ? rawQuantityUnit
        : null;
    const rawQuantityConfidence = asNullableNumber(item.quantity_confidence);
    const position =
      normalizeFoodImagePosition(item.position, imageDimensions) ??
      normalizeFoodImagePosition(item.bounding_box, imageDimensions) ??
      normalizeFoodImagePosition(item.bbox, imageDimensions);

    if (!foodName || !position) {
      return null;
    }

    const confidence = asNullableNumber(item.confidence);

    return {
      foodName,
      productName,
      brand,
      confidence:
        confidence === null ? null : roundNormalizedCoordinate(confidence),
      position,
      estimatedQuantity:
        rawEstimatedQuantity !== null && rawEstimatedQuantity > 0
          ? roundToOneDecimal(Math.min(rawEstimatedQuantity, 5000))
          : null,
      estimatedQuantityUnit,
      quantityConfidence:
        rawQuantityConfidence === null
          ? null
          : roundNormalizedCoordinate(rawQuantityConfidence),
    };
  }

  private hasSuspiciousFoodImagePositions(
    predictions: FoodImagePrediction[],
  ): boolean {
    if (predictions.length < 2) {
      return false;
    }

    const yValues = predictions.map((prediction) => prediction.position.y);
    const uniqueYValues = new Set(yValues);

    return (
      uniqueYValues.size === 1 && (uniqueYValues.has(0) || uniqueYValues.has(1))
    );
  }

  private async repairFoodImagePredictionPositionsWithGemini(
    file: Express.Multer.File,
    predictions: FoodImagePrediction[],
    imageDimensions: FoodImageDimensions | null = null,
    timing?: ChatTimingLogger,
  ): Promise<FoodImagePrediction[]> {
    const prompt = `
음식 사진과 1차 인식 음식 목록을 보고, 각 음식의 실제 중심 좌표만 다시 계산해서 JSON object로 반환해.

규칙:
- 반드시 JSON object만 반환하고 마크다운, 설명, 코드펜스는 금지
- food_index는 입력 음식 목록의 index 값을 그대로 사용해
- position.x는 왼쪽 0, 오른쪽 1 기준의 음식 중심 좌표야
- position.y는 위쪽 0, 아래쪽 1 기준의 음식 중심 좌표야
- position은 순위, 행 번호, 라벨 위치가 아니라 사진 속 음식 자체의 중심 좌표야
- 음식 중심이 이미지 아래쪽 끝에 붙어있지 않다면 y에 1을 쓰지 마
- 확실하지 않더라도 보이는 음식의 중심을 최대한 추정해

입력 음식 목록:
${JSON.stringify(
  predictions.map((prediction, index) => ({
    index,
    food_name: prediction.foodName,
    product_name: prediction.productName ?? null,
    brand: prediction.brand,
  })),
)}

반환 shape:
{
  "positions": [
    {
      "food_index": 0,
      "position": {
        "x": 0.29,
        "y": 0.45
      }
    }
  ]
}
`.trim();

    try {
      const data = await this.chatGeminiCaller.callGeminiJsonWithImage(
        prompt,
        file,
      );
      const positions: unknown[] = Array.isArray(data?.positions)
        ? data.positions
        : [];
      const positionMap = new Map<number, FoodImagePosition>();

      positions.forEach((value) => {
        if (!value || typeof value !== 'object') {
          return;
        }

        const item = value as Record<string, unknown>;
        const foodIndex = asNullableNumber(item.food_index);
        const position = normalizeFoodImagePosition(
          item.position,
          imageDimensions,
        );

        if (
          foodIndex === null ||
          !Number.isInteger(foodIndex) ||
          foodIndex < 0 ||
          foodIndex >= predictions.length ||
          !position
        ) {
          return;
        }

        positionMap.set(foodIndex, position);
      });

      const repairedPredictions = predictions.map((prediction, index) => ({
        ...prediction,
        position: positionMap.get(index) ?? prediction.position,
      }));

      timing?.mark('food_image_position_repair_completed', {
        repairedCount: positionMap.size,
      });

      return repairedPredictions;
    } catch (error) {
      if (isRequestCancellationError(error)) {
        throw error;
      }
      console.warn('[CHAT] food image position repair failed', {
        message: error instanceof Error ? error.message : String(error),
      });
      timing?.mark('food_image_position_repair_failed');

      return predictions;
    }
  }

  private async rematchMenuBoardCandidatesWithGemini(
    recognition: MenuBoardRecognitionResult,
    candidates: MenuRecognitionCandidate[],
    timing?: ChatTimingLogger,
  ): Promise<MenuRecognitionCandidate[]> {
    if (recognition.recognizedTexts.length === 0 || candidates.length === 0) {
      timing?.mark('menu_board_gemini_rematch_skipped', {
        recognizedTextCount: recognition.recognizedTexts.length,
        candidateCount: candidates.length,
      });
      return [];
    }

    const prompt = `
메뉴판 OCR 결과와 서버가 추린 후보 메뉴만 보고 최종 매칭되는 메뉴 id를 골라 JSON object로 반환해.

규칙:
- 반드시 JSON object만 반환하고 마크다운, 설명, 코드펜스는 금지
- 후보 목록에 없는 메뉴 id는 절대 반환하지 마
- OCR 텍스트와 후보 메뉴명이 같은 메뉴를 우선 선택해
- 브랜드/카테고리는 보조 정보로만 사용해
- 확실하지 않은 후보는 제외해
- candidate_menu_ids는 중복 없이 최대 30개까지만 반환해

OCR 결과:
${JSON.stringify(recognition)}

후보 메뉴:
${JSON.stringify(candidates)}

반환 shape:
{
  "candidate_menu_ids": [1, 2, 3]
}
`.trim();

    try {
      const data = await this.chatGeminiCaller.callGeminiJson(prompt);
      timing?.mark('menu_board_gemini_rematch_request_completed', {
        candidateCount: candidates.length,
      });
      const candidateIds: unknown[] = Array.isArray(data?.candidate_menu_ids)
        ? data.candidate_menu_ids
        : [];
      const candidateMap = new Map(candidates.map((menu) => [menu.id, menu]));

      return Array.from(
        new Set(
          candidateIds
            .map((value) => Number(value))
            .filter((id) => Number.isInteger(id) && candidateMap.has(id)),
        ),
      )
        .map((id) => candidateMap.get(id)!)
        .slice(0, 30);
    } catch (error) {
      if (isRequestCancellationError(error)) {
        throw error;
      }
      timing?.mark('menu_board_gemini_rematch_failed', {
        candidateCount: candidates.length,
      });
      return [];
    }
  }

  private assertFoodImageRecognizable(value: any): void {
    const failureReason = this.asFoodImageRecognitionFailureReason(
      value?.failure_reason,
    );
    const isFailed = value?.recognition_status === 'failed';

    if (!isFailed && !failureReason) {
      return;
    }

    throw new BadRequestException(
      failureReason
        ? FOOD_IMAGE_RECOGNITION_FAILURE_MESSAGES[failureReason]
        : 'food image could not be recognized',
    );
  }

  private asFoodImageRecognitionFailureReason(
    value: unknown,
  ): FoodImageRecognitionFailureReason | null {
    if (typeof value !== 'string') {
      return null;
    }

    return value in FOOD_IMAGE_RECOGNITION_FAILURE_MESSAGES
      ? (value as FoodImageRecognitionFailureReason)
      : null;
  }

  async generateMenuBoardCandidatePlanWithGemini(
    file: Express.Multer.File,
    intent: ParsedChatIntent,
    userContext: GenericMenuCandidateUserContext,
    chatContext: ChatContextSummary,
    timing?: ChatTimingLogger,
  ): Promise<GenericMenuCandidatePlan> {
    const prompt = `
메뉴판 사진을 보고, 먼저 사용자에게 보낼 자연스러운 intro_message를 작성하고,
메뉴판 내용을 이후 대화에서 참고할 수 있도록 image_summary로 요약하고,
그 intro_message 안에 실제로 언급한 메뉴/음식/브랜드/카테고리 후보만 menu_candidates로 추출해줘.
반드시 JSON만 반환하고 코드펜스는 쓰지 마.

작성 규칙:
- intro_message는 사진 속 메뉴판과 사용자 식사 정보를 보고 가장 자연스럽다고 느끼는 답변을 먼저 작성해
- intro_message 작성 시 DB 매칭 가능성, 메뉴 카드 노출 가능성, 후보 추출 가능성을 의식하지 마
- image_summary는 이후 대화에서 원본 메뉴판 없이도 맥락을 이해할 수 있게 메뉴판 종류, 확인된 주요 메뉴, 브랜드/업종 단서를 1~2문장으로 요약해
- image_summary에는 확실히 보이는 내용만 쓰고, 구체적인 영양 수치는 쓰지 마
- intro_message에는 특정 브랜드명/매장명을 직접 언급하지 마. 브랜드 단서가 있어도 "이 메뉴판에서는", "이 구성에서는"처럼 표현해
- 가격, 원산지, 알레르기 안내, 광고 문구, 주류/음료 메뉴는 음식 추천에 필요할 때가 아니면 언급하지 마
- 메뉴판에 보이는 음식 중 사용자에게 추천할 만한 메뉴만 자연스럽게 언급해
- 사용자 목표, 오늘 실제 기록된 식사, 남은 섭취 여유, 이전 채팅 맥락은 판단에 적극 반영해
- 사용자 식사 정보의 todayLoggedMealSummary와 최근 대화 맥락의 recent_meal_records_3_days만 실제로 기록된 섭취 메뉴야
- 최근 대화 맥락의 recommendation_card_menu_names_not_consumed, feedback_card_menu_names_not_consumed는 이전 답변 카드/후보일 뿐이며 사용자가 먹은 음식으로 간주하지 마
- 단, recent_messages의 discussed_food_names_not_consumed와 previous_discussed_food_names_not_consumed는 실제 섭취 기록은 아니지만 사용자가 "그거", "이거", "거기에", "같이", "반찬 없이", "밥이랑만"처럼 주어를 생략한 후속 질문을 할 때 현재 대화 주제 음식으로 참고해
- 이 대화 주제 음식은 답변 맥락 해석에만 사용하고, 사용자가 먹었다고 단정하지 마
- 사용자가 직접 "먹었어", "먹은 것", "오늘 먹은"처럼 말했거나 todayLoggedMealSummary 또는 recent_meal_records_3_days에 있는 메뉴만 섭취했다고 판단해
- 사용자의 실제 현재 시각을 알 수 없으니 사용자가 직접 말하지 않은 시간대/날짜/남은 하루를 추정하거나 언급하지 마
- 단, 메뉴판 이미지나 이전 채팅 맥락에서 시간 관련 표현이 직접 제공된 경우 그 표현은 그대로 반영해도 돼
- target_meal_calories 같은 서비스 내부 계산 기준이나 "이번 끼니 목표 칼로리" 표현은 사용자에게 말하지 마
- intro_message에는 칼로리, 탄수화물 g, 단백질 g, 지방 g, 나트륨 mg, 비율 % 같은 구체적인 영양 수치를 절대 쓰지 마
- 영양 설명이 필요하면 "단백질을 챙기기 좋아", "부담이 적어", "지방이 높은 편이야"처럼 정성적으로만 말해
- menu_candidates는 intro_message 안에 실제로 등장한 특정 메뉴/음식/브랜드/카테고리만 추출해
- intro_message에 메뉴가 명확히 등장하지 않으면 menu_candidates는 빈 배열로 둬
- intro_message에서 직접 말하지 않은 메뉴를 menu_candidates에 새로 만들지 마
- 각 후보는 name, brand, category만 작성해
- name은 메뉴판/intro_message에 등장한 메뉴명을 DB 매칭에 좋은 대표 음식명으로 정제해서 작성해
- name에서 세트, 정식, 단품, 메뉴, 인기, 추천, BEST, 1인, 2인, 증정 같은 판매 형태/홍보 표현은 제거해
- name에서 괄호 속 구성 설명이나 "+ 밥 + 샐러드" 같은 부가 구성은 제거하고 핵심 음식명만 남겨
- 예: "돈카츠 세트" -> "돈카츠", "필라프 정식" -> "필라프", "[1인 스파게티 증정] 생선카츠 정식 세트" -> "생선카츠"
- brand는 메뉴판에서 명확할 때만 넣어. 불명확하면 null
- category는 명확할 때만 넣어. 불명확하면 null
- 후보는 intro_message에 언급된 순서와 중요도 기준으로 최대 10개
- 아래 사용자 식사 정보는 후보 생성과 답변 개인화를 위한 내부 참고 정보야

정규화 의도:
${JSON.stringify(intent)}

사용자 식사 정보:
${JSON.stringify(userContext)}

이전 채팅 맥락:
${JSON.stringify(this.chatConversationMemory.toLightweightChatContext(chatContext))}

반환 shape:
{
  "intro_message": "string",
  "image_summary": "중식 메뉴판으로 보이며 소고기건두부볶음, 유린기, 꿔바로우, 고기만두 같은 메뉴가 확인돼.",
  "menu_candidates": [
    {
      "name": "꿔바로우",
      "brand": null,
      "category": "중식"
    }
  ]
}
`.trim();

    const data = await this.chatGeminiCaller.callGeminiJsonWithImage(
      prompt,
      file,
    );
    timing?.mark('menu_board_gemini_plan_completed');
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
    const imageSummary =
      asNonEmptyString(data?.image_summary)?.slice(0, 500) ?? null;

    console.log('[CHAT] menu board Gemini plan', {
      introMessage,
      imageSummary,
      candidates: normalizedCandidates,
    });
    timing?.mark('menu_board_gemini_candidate_names_logged', {
      generatedCount: normalizedCandidates.length,
    });

    return {
      introMessage,
      imageSummary,
      candidates: normalizedCandidates,
    };
  }

  toFoodImageRecognizedMenuResponse(
    food: RecognizedFoodImageMenu,
  ): ChatFoodImageRecognizedMenuResponseDto {
    const position = new ChatFoodImagePositionResponseDto();
    position.x = food.position.x;
    position.y = food.position.y;

    const response = new ChatFoodImageRecognizedMenuResponseDto();
    response.menu_id = food.id;
    response.menu_name = stripPublicMenuSourcePrefix(food.name);
    response.brand = food.brand;
    response.category = food.category;
    response.confidence = food.confidence;
    response.estimated_quantity = food.estimatedQuantity;
    response.estimated_quantity_unit = food.estimatedQuantityUnit;
    response.quantity_confidence = food.quantityConfidence;
    response.position = position;
    return response;
  }

  private normalizeNutritionLabelRecognition(
    value: any,
  ): NutritionLabelRecognitionValue {
    const weightRaw = value?.weight;
    const weight = asNullableNumber(weightRaw) ?? 0;
    let unit = 0;

    try {
      unit = this.asNutritionUnit(value?.unit, weightRaw);
    } catch (error) {
      if (weight > 0) {
        throw error;
      }
    }

    return {
      unit,
      weight: roundToOneDecimal(weight),
      calories: this.asRequiredNutritionNumber(value?.calories, 'calories'),
      carbs: roundNullableToOneDecimal(asNullableNumber(value?.carbs)),
      sugars: roundNullableToOneDecimal(asNullableNumber(value?.sugars)),
      sugar_alchol: roundNullableToOneDecimal(
        asNullableNumber(
          firstDefined(
            value?.sugar_alchol,
            value?.sugar_alcohol,
            value?.alternative_sweetener,
            value?.alternative_sweeteners,
            value?.sweetener,
            value?.sweeteners,
            value?.sugar_substitute,
            value?.sugar_substitutes,
          ),
        ),
      ),
      dietary_fiber: roundNullableToOneDecimal(
        asNullableNumber(value?.dietary_fiber),
      ),
      protein: roundNullableToOneDecimal(asNullableNumber(value?.protein)),
      fat: roundNullableToOneDecimal(asNullableNumber(value?.fat)),
      sat_fat: roundNullableToOneDecimal(asNullableNumber(value?.sat_fat)),
      trans_fat: roundNullableToOneDecimal(asNullableNumber(value?.trans_fat)),
      un_sat_fat: roundNullableToOneDecimal(
        asNullableNumber(value?.un_sat_fat),
      ),
      sodium: roundNullableToOneDecimal(asNullableNumber(value?.sodium)),
      caffeine: roundNullableToOneDecimal(asNullableNumber(value?.caffeine)),
      potassium: roundNullableToOneDecimal(asNullableNumber(value?.potassium)),
      cholesterol: roundNullableToOneDecimal(
        asNullableNumber(value?.cholesterol),
      ),
      alcohol: roundNullableToOneDecimal(asNullableNumber(value?.alcohol)),
    };
  }

  private asNutritionUnit(value: unknown, ...hints: unknown[]): number {
    if (value === 0 || value === '0') {
      return 0;
    }

    if (value === 1 || value === '1') {
      return 1;
    }

    const texts = [value, ...hints]
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.toLowerCase());

    if (texts.some((text) => text.includes('ml'))) {
      return 1;
    }

    if (texts.some((text) => isGramUnitText(text))) {
      return 0;
    }

    throw new ServiceUnavailableException(
      'Nutrition label recognition returned invalid unit',
    );
  }

  private asRequiredNutritionNumber(value: unknown, fieldName: string): number {
    const parsed = asNullableNumber(value);

    if (parsed === null) {
      throw new ServiceUnavailableException(
        `Nutrition label recognition returned invalid ${fieldName}`,
      );
    }

    return roundToOneDecimal(parsed);
  }

  buildNutritionLabelFallbackIntro(
    nutrition: NutritionLabelRecognitionValue,
  ): string {
    const protein = nutrition.protein ?? 0;
    const sodium = nutrition.sodium ?? 0;
    const fat = nutrition.fat ?? 0;

    if (protein >= 15 && sodium >= 600) {
      return '단백질은 챙기기 좋지만 나트륨 부담은 있는 편이야. 다른 끼니는 조금 담백하게 맞춰봐.';
    }

    if (fat >= 15) {
      return '지방이 높은 편이라 양 조절이 중요해. 든든하게 먹되 다른 메뉴는 가볍게 붙이는 게 좋아.';
    }

    if (protein >= 10) {
      return '단백질을 챙기기 괜찮은 구성이야. 오늘 실제 식사 흐름에 맞춰 부담 없는 양으로 먹어.';
    }

    return '영양성분표 기준으로 보면 양 조절만 잘하면 무난하게 먹을 수 있어. 부족한 단백질은 다른 음식으로 보완해.';
  }
}
