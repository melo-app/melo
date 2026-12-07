import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChatUserMemoryEntity } from './entity/chat-user-memory.entity';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatUserRecordReader } from './chat-user-record-reader';
import {
  CHAT_CONSUMPTION_INTERPRETATION,
  ChatConversationMemory,
} from './chat-conversation-memory';
import {
  CHAT_RECORD_CONTEXT_DAYS,
  RecentMealRecordContextItem,
} from './chat-context';
import { normalizeTargetRatio } from './chat-recommendation-score.util';
import { goalToLabel } from './chat-text-prompt.util';

// 식당 메뉴 추천 순위(핵심 범위 "식당 메뉴 추천 순위", docs/core-scope.md). 분리 지도(#23)의 "06 식당 메뉴 추천" 묶음(#68에서 ChatService에서 옮김).
// RestaurantService가 주입받아 사용자 문맥(getRestaurantRecommendationUserContext)과
// Gemini 세 필터 순위(rankRestaurantMenusByFilter)를 부른다. 필터 간 중복 제거·규칙 기반 대체 순위·캐시는
// RestaurantService와 restaurant-recommendation-ranking.util이 한다.
// 본문은 ChatService에서 그대로 옮겼고, 위임 goalToLabel·normalizeTargetRatio만 같은 util 직접 호출로 바꿨다(#68 결정 1).
// Gemini 실패는 잡지 않고 던진다(호출자 RestaurantService가 규칙 기반으로 대체하고 캐시하지 않는다).

const RESTAURANT_RECOMMENDATION_RANKING_SIZE = 10;

export type RestaurantRecommendationFilter = '균형' | '저칼로리' | '단백질';

export type RestaurantMenuRankings = Record<
  RestaurantRecommendationFilter,
  number[]
>;

export type RestaurantRecommendationMenuInput = {
  menu_id: number;
  menu_name: string;
  menu_category: string | null;
  calories: number;
  carbs: number | null;
  sugars: number | null;
  dietary_fiber: number | null;
  protein: number | null;
  fat: number | null;
  saturated_fat: number | null;
  sodium: number | null;
  unit: number;
  weight: number | null;
  unit_quantity: string;
};

export type RestaurantRecommendationUserContext = {
  user_profile: Record<string, unknown>;
  long_term_profile_traits: string | null;
  recent_meal_records_3_days: RecentMealRecordContextItem[];
};

@Injectable()
export class ChatRestaurantMenuRanker {
  constructor(
    @InjectRepository(ChatUserMemoryEntity)
    private readonly chatUserMemoryRepository: Repository<ChatUserMemoryEntity>,
    private readonly chatGeminiCaller: ChatGeminiCaller,
    private readonly chatUserRecordReader: ChatUserRecordReader,
    private readonly chatConversationMemory: ChatConversationMemory,
  ) {}

  // 식당 메뉴 추천 입력. 채팅 메시지·세션 요약처럼 대화마다 바뀌는 값은 넣지 않아
  // 식단 기록과 프로필이 같으면 입력도 같다(호출부가 이 값으로 결과 캐시 키를 만든다).
  async getRestaurantRecommendationUserContext(
    userId: number,
  ): Promise<RestaurantRecommendationUserContext> {
    const [userInfo, recentMealRecords, memory] = await Promise.all([
      this.chatUserRecordReader.getRequiredUserInfo(userId),
      this.chatUserRecordReader.getRecentMealRecordContext(
        userId,
        CHAT_RECORD_CONTEXT_DAYS,
      ),
      this.chatUserMemoryRepository.findOneBy({ userId }),
    ]);

    return {
      user_profile: {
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
      },
      long_term_profile_traits:
        this.chatConversationMemory.normalizeVerifiedProfileTraits(
          memory?.profileTraits,
        ),
      // mealMenus 관계는 조회 순서가 보장되지 않아 캐시 키가 흔들리지 않게 정렬한다.
      recent_meal_records_3_days: recentMealRecords.map((record) => ({
        ...record,
        menus: [...record.menus].sort((a, b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)),
        ),
      })),
    };
  }

  // 세 필터(균형·저칼로리·단백질)의 메뉴 순위를 Gemini 한 번으로 받는다.
  // 필터 간 중복 제거는 호출부(RestaurantService)가 우선순위대로 한다.
  async rankRestaurantMenusByFilter(params: {
    restaurantName: string;
    restaurantCategory: string | null;
    userContext: RestaurantRecommendationUserContext;
    menus: RestaurantRecommendationMenuInput[];
  }): Promise<RestaurantMenuRankings> {
    const prompt = `
식당 메뉴를 세 가지 기준별로 사용자에게 적합한 순서대로 정렬하고 JSON object만 반환해.
마크다운, 설명, 코드펜스는 쓰지 마.

기준:
- balanced(균형): 사용자 목표와 탄수화물·단백질·지방 구성을 종합해 판단해.
- low_calorie(저칼로리): 실제 제공량 기준 칼로리가 낮은 주문 가능한 메뉴를 앞에 둬.
- protein(단백질): 실제 제공량의 단백질과 칼로리 대비 단백질을 함께 고려해.

규칙:
- 세 기준 모두 한 끼로 주문할 메뉴만 골라. 소스·시즈닝·토핑·재료만 따로 고르지 마.
- 기준마다 가장 적합한 메뉴부터 최대 ${RESTAURANT_RECOMMENDATION_RANKING_SIZE}개를 독립적으로 정렬해. 기준 사이에 같은 메뉴가 있어도 돼.
- 사용자 정보나 기록에 없는 내용은 추측하지 마.
- 반드시 제공된 menu_id만 사용하고, 한 기준 안에서 중복 ID나 새 메뉴를 만들지 마.
- 영양성분이 null인 항목은 0이 아니라 미제공 데이터야.

식당:
${JSON.stringify({ name: params.restaurantName, category: params.restaurantCategory })}

사용자 기본 정보:
${JSON.stringify(params.userContext.user_profile)}

사용자가 직접 말한 장기 특성:
${JSON.stringify(params.userContext.long_term_profile_traits)}

최근 3일 식사 기록:
${JSON.stringify({
  consumption_interpretation: CHAT_CONSUMPTION_INTERPRETATION,
  records: params.userContext.recent_meal_records_3_days,
})}

선택 가능한 메뉴:
${JSON.stringify(params.menus)}

반환 shape:
{
  "balanced": [1, 2, 3],
  "low_calorie": [3, 1, 2],
  "protein": [2, 3, 1]
}
`.trim();

    const data = await this.chatGeminiCaller.callGeminiJson(prompt, {
      context: 'restaurant-menu-recommendation',
      systemInstruction:
        '제공된 사용자 정보와 식당 메뉴 영양성분만 근거로 사용하는 식당 메뉴 선택기야.',
      temperature: 0,
    });
    const allowedIds = new Set(params.menus.map((menu) => menu.menu_id));
    const validateIds = (rawIds: unknown): number[] => {
      const validatedIds: number[] = [];
      for (const rawId of Array.isArray(rawIds) ? rawIds : []) {
        const menuId = Number(rawId);
        if (
          Number.isInteger(menuId) &&
          allowedIds.has(menuId) &&
          !validatedIds.includes(menuId)
        ) {
          validatedIds.push(menuId);
        }
      }

      return validatedIds.slice(0, RESTAURANT_RECOMMENDATION_RANKING_SIZE);
    };

    return {
      균형: validateIds(data?.balanced),
      저칼로리: validateIds(data?.low_calorie),
      단백질: validateIds(data?.protein),
    };
  }
}
