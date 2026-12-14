import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import {
  containsIgnoreCase,
  inIgnoreCase,
  likeLiteral,
  startsWithIgnoreCase,
} from '../config/db-dialect';
import { MenuEntity } from '../home/entity/menu.entity';
import { MenuVectorService } from '../vector/menu-vector.service';
import {
  searchMenusByTextOrThrowVectorFailure,
  VectorSearchFailedError,
} from '../vector/vector-search-failure';
import {
  isGenericPlainSaltName,
  PREFERRED_REFINED_SALT_MENU_ID,
  stripPublicMenuSourcePrefix,
} from '../utils/menu-name.util';
import { mapWithConcurrency } from '../utils/concurrency.util';
import { FoodImageMenuCatalog } from '../food-image/food-image-menu-catalog';
import { FoodImageMenuCandidate } from '../food-image/food-image.types';
import { asNonEmptyString, mergeMenusById } from './chat-value.util';
import {
  SimilarityMenu,
  findMostSimilarMenu,
  findMostSimilarMenuAboveThreshold,
  normalizeCompactText,
  normalizeMenuMatchText,
} from './menu-text-similarity.util';
import { ParsedChatIntent } from './chat-intent.util';
import { MacroAmounts } from './chat-recommendation-score.util';
import { CHAT_RESPONSE_SYSTEM_INSTRUCTION } from './chat-text-prompt.util';
import { ChatGeminiCaller, ChatTimingLogger } from './chat-gemini-caller';
import {
  buildNormalizedMenuNameSqlExpression,
  isValidGenericMenuCandidateName,
  normalizeGenericMenuCandidateName,
} from './chat-meal-record-menu-name.util';
import {
  ChatContextSummary,
  ChatConversationMemory,
} from './chat-conversation-memory';
import {
  ChatRecommendationCandidateFinder,
  DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX,
} from './chat-recommendation-candidate-finder';

// 일반 메뉴 후보 매칭(Gemini가 만든 일반 메뉴 후보 → DB 메뉴). 분리 지도(#23)의 "11 일반 메뉴 후보 매칭" 묶음(#59에서 ChatService에서 옮김).
// 채팅 추천 후보 생성(generateGenericMenuCandidatePlanWithGemini), 벡터 매칭(matchGenericMenuCandidatesToDbMenusByVector),
// 피드백·자연어 식사 기록 매칭(matchGenericMenuCandidatesToFeedbackMenus), Gemini 재매칭, 키워드·정확 일치 대체,
// 로컬 매칭(벡터를 끈 경로와 #39 벡터 오류 대체, #52 FoodImageMenuCatalog 캐시)을 맡는다.
// 벡터 설정·브랜드 판정·메뉴 id 조회는 묶음 03(ChatRecommendationCandidateFinder)을 부른다(의존은 11 → 03 한 방향, #59 결정).

export type GenericMenuCandidate = {
  name: string;
  originalName: string | null;
  brand: string | null;
  category: string | null;
};

type GenericMenuCandidateRematchResult = {
  completed: boolean;
  menu: MenuEntity | null;
};

type GenericMenuCandidateMatchOptions = {
  disableDefaultNamePrefix?: boolean;
  useIntentCategoryFilters?: boolean;
  exactOnly?: boolean;
  forceBestVectorMatch?: boolean;
  // 벡터 검색이 실패해 벡터를 끈 경로로 다시 돌 때만 true(matchGenericMenuCandidatesToFeedbackMenus).
  skipVectorSearch?: boolean;
};

export type GenericMenuCandidatePlan = {
  introMessage: string | null;
  imageSummary?: string | null;
  candidates: GenericMenuCandidate[];
};

export type GenericMenuCandidateUserContext = {
  goal: string;
  remainingCalories: number;
  remainingMacros: MacroAmounts;
  recentMenuSummary: string;
  todayLoggedMealSummary: string;
  contextCaution: string;
};

@Injectable()
export class ChatGenericMenuMatcher {
  constructor(
    @InjectRepository(MenuEntity)
    private readonly menuRepository: Repository<MenuEntity>,
    private readonly chatGeminiCaller: ChatGeminiCaller,
    private readonly chatConversationMemory: ChatConversationMemory,
    private readonly chatRecommendationCandidateFinder: ChatRecommendationCandidateFinder,
    private readonly foodImageMenuCatalog: FoodImageMenuCatalog,
    @Optional()
    private readonly menuVectorService?: MenuVectorService,
  ) {}

  async generateGenericMenuCandidatePlanWithGemini(
    input: string,
    intent: ParsedChatIntent,
    userContext: GenericMenuCandidateUserContext,
    chatContext: ChatContextSummary,
    timing?: ChatTimingLogger,
  ): Promise<GenericMenuCandidatePlan> {
    const prompt = `
메뉴 추천 요청에 대해, 먼저 사용자에게 보낼 자연스러운 intro_message를 작성하고,
그 intro_message 안에 실제로 언급한 메뉴/음식/브랜드/카테고리 후보만 menu_candidates로 추출해줘.
반드시 JSON만 반환하고 코드펜스는 쓰지 마.

작성 규칙:
- intro_message는 사용자의 입력만 보고 가장 자연스럽다고 느끼는 답변을 먼저 작성해
- intro_message 작성 시 DB 매칭 가능성, 메뉴 카드 노출 가능성, 후보 추출 가능성을 의식하지 마
- 메뉴명/브랜드명/카테고리를 반드시 말해야 한다는 압박 없이, 필요할 때만 자연스럽게 언급해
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
- "밥 반공기", "밥 한 공기", "공기밥 조금"처럼 수량/양 표현이 붙으면 food_name은 대표 음식명으로 정제해서 "밥" 또는 "공기밥"처럼 작성해
- brand는 intro_message 또는 사용자 입력에서 명확할 때만 넣어. 불명확하면 null
- category는 명확할 때만 넣어. 불명확하면 null
- 후보는 intro_message에 언급된 순서와 중요도 기준으로 최대 10개
- 아래 사용자 식사 정보는 후보 생성과 답변 개인화를 위한 내부 참고 정보야
- 사용자 식사 정보의 todayLoggedMealSummary와 최근 대화 맥락의 recent_meal_records_3_days만 실제로 기록된 섭취 메뉴야
- 최근 대화 맥락의 recommendation_card_menu_names_not_consumed, feedback_card_menu_names_not_consumed는 이전 답변 카드/후보일 뿐이며 사용자가 먹은 음식으로 간주하지 마
- 단, recent_messages의 discussed_food_names_not_consumed와 previous_discussed_food_names_not_consumed는 실제 섭취 기록은 아니지만 사용자가 "그거", "이거", "거기에", "같이", "반찬 없이", "밥이랑만"처럼 주어를 생략한 후속 질문을 할 때 현재 대화 주제 음식으로 참고해
- 이 대화 주제 음식은 답변 맥락 해석에만 사용하고, 사용자가 먹었다고 단정하지 마
- 사용자가 직접 "먹었어", "먹은 것", "오늘 먹은"처럼 말했거나 todayLoggedMealSummary 또는 recent_meal_records_3_days에 있는 메뉴만 섭취했다고 판단해
- 오늘 실제 기록 메뉴와 최근 추천 메뉴가 있다면 같은 메뉴를 반복 추천하지 말고 사용자의 목표와 남은 섭취 여유에 맞춰 다양하게 제안해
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
      "food_name": "치킨",
      "original_name": null,
      "brand": null,
      "category": "치킨"
    }
  ]
}
`.trim();

    const data = await this.chatGeminiCaller.callGeminiJson(prompt, {
      context: 'generic-menu-candidates',
      systemInstruction: CHAT_RESPONSE_SYSTEM_INSTRUCTION,
    });
    const candidates = Array.isArray(data?.menu_candidates)
      ? data.menu_candidates
      : [];
    const normalizedCandidates = candidates
      .map((candidate) => this.normalizeGenericMenuCandidate(candidate))
      .filter((candidate): candidate is GenericMenuCandidate => !!candidate)
      .slice(0, this.getGeminiGenericMenuCandidateLimit());

    const introMessage =
      asNonEmptyString(data?.intro_message)?.slice(0, 300) ?? null;
    console.log('[CHAT] Gemini recommendation plan', {
      introMessage,
      candidates: normalizedCandidates,
    });
    timing?.mark('gemini_generic_candidate_names_logged', {
      generatedCount: normalizedCandidates.length,
    });

    return {
      introMessage,
      candidates: normalizedCandidates,
    };
  }

  async matchGenericMenuCandidatesToDbMenusByVector(
    userId: number,
    genericCandidates: GenericMenuCandidate[],
    intent: ParsedChatIntent,
    timing?: ChatTimingLogger,
    options: GenericMenuCandidateMatchOptions = {},
  ): Promise<MenuEntity[]> {
    if (
      !this.chatRecommendationCandidateFinder.isVectorSearchEnabled() ||
      !this.menuVectorService
    ) {
      return await this.matchGenericMenuCandidatesToDbMenusLocally(
        userId,
        genericCandidates,
      );
    }

    const menuVectorService = this.menuVectorService;
    const matchLogs: Array<{
      candidateIndex: number;
      candidate: Pick<GenericMenuCandidate, 'name' | 'brand' | 'category'>;
      source: 'vector' | 'keyword_fallback' | 'none';
      menuId: number | null;
      menuName: string | null;
      menuBrand: string | null;
    }> = [];
    const supportedCandidateBrandKeys =
      await this.getSupportedGenericCandidateBrandKeys(
        userId,
        genericCandidates,
      );
    const matchedMenus = await mapWithConcurrency(
      genericCandidates.map((candidate, candidateIndex) => ({
        candidate,
        candidateIndex,
      })),
      this.getGeminiGenericMenuVectorConcurrency(),
      async ({ candidate, candidateIndex }) => {
        const brandFilters =
          this.chatRecommendationCandidateFinder.hasBrandIntent(intent)
            ? this.getGenericCandidateVectorBrands(
                candidate,
                supportedCandidateBrandKeys,
              )
            : null;
        const shouldUseDefaultScope =
          !this.chatRecommendationCandidateFinder.hasBrandIntent(intent) ||
          this.shouldUseDefaultGenericCandidateMenuScope(
            candidate,
            supportedCandidateBrandKeys,
          );
        const exactFallbackMenu =
          await this.findGenericCandidateMenuByKeywordFallback(
            userId,
            candidate,
            intent,
            supportedCandidateBrandKeys,
            {
              ...options,
              exactOnly: true,
            },
          );

        if (exactFallbackMenu) {
          matchLogs.push({
            candidateIndex,
            candidate: {
              name: candidate.name,
              brand: candidate.brand,
              category: candidate.category,
            },
            source: 'keyword_fallback',
            menuId: exactFallbackMenu.id,
            menuName: stripPublicMenuSourcePrefix(exactFallbackMenu.name),
            menuBrand: exactFallbackMenu.brand ?? null,
          });
          return exactFallbackMenu;
        }

        const matchByVector = async (
          useDefaultPrefix: boolean,
          vectorBrandFilters: string[] | null = brandFilters,
        ) => {
          const vectorResults = await searchMenusByTextOrThrowVectorFailure(
            menuVectorService,
            this.buildSingleGenericCandidateVectorQuery(candidate, intent),
            {
              userId,
              limit: this.getGeminiGenericMenuPerCandidateLimit(),
              brands: vectorBrandFilters,
              category: null,
              namePrefix:
                useDefaultPrefix &&
                !options.disableDefaultNamePrefix &&
                shouldUseDefaultScope
                  ? DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX
                  : null,
              maxCalories: intent.nutrition_constraints.max_calories,
              minProtein: intent.nutrition_constraints.min_protein,
            },
          );
          const menuIds = vectorResults.map((result) => result.menuId);
          const vectorMenus =
            await this.chatRecommendationCandidateFinder.getMenusByIds(
              userId,
              menuIds,
            );
          const rematchResult =
            await this.rematchGenericCandidateMenuWithGemini(
              candidate,
              vectorMenus,
              timing,
              'recommendation',
            );

          if (rematchResult.completed) {
            return rematchResult.menu;
          }

          return this.findMostSimilarGenericCandidateMenuAboveThreshold(
            candidate,
            vectorMenus,
            25,
          );
        };

        const matchedMenu =
          (await matchByVector(true)) ??
          (brandFilters && brandFilters.length > 0
            ? await matchByVector(true, null)
            : null);

        if (matchedMenu) {
          matchLogs.push({
            candidateIndex,
            candidate: {
              name: candidate.name,
              brand: candidate.brand,
              category: candidate.category,
            },
            source: 'vector',
            menuId: matchedMenu.id,
            menuName: stripPublicMenuSourcePrefix(matchedMenu.name),
            menuBrand: matchedMenu.brand ?? null,
          });
          return matchedMenu;
        }

        const keywordFallbackMenu =
          await this.findGenericCandidateMenuByKeywordFallback(
            userId,
            candidate,
            intent,
            supportedCandidateBrandKeys,
            options,
          );

        if (keywordFallbackMenu) {
          matchLogs.push({
            candidateIndex,
            candidate: {
              name: candidate.name,
              brand: candidate.brand,
              category: candidate.category,
            },
            source: 'keyword_fallback',
            menuId: keywordFallbackMenu.id,
            menuName: stripPublicMenuSourcePrefix(keywordFallbackMenu.name),
            menuBrand: keywordFallbackMenu.brand ?? null,
          });
          return keywordFallbackMenu;
        }

        if (shouldUseDefaultScope && !options.disableDefaultNamePrefix) {
          const broadVectorMatchedMenu =
            (await matchByVector(false)) ??
            (brandFilters && brandFilters.length > 0
              ? await matchByVector(false, null)
              : null);

          if (broadVectorMatchedMenu) {
            matchLogs.push({
              candidateIndex,
              candidate: {
                name: candidate.name,
                brand: candidate.brand,
                category: candidate.category,
              },
              source: 'vector',
              menuId: broadVectorMatchedMenu.id,
              menuName: stripPublicMenuSourcePrefix(
                broadVectorMatchedMenu.name,
              ),
              menuBrand: broadVectorMatchedMenu.brand ?? null,
            });
            return broadVectorMatchedMenu;
          }

          const broadKeywordFallbackMenu =
            await this.findGenericCandidateMenuByKeywordFallback(
              userId,
              candidate,
              intent,
              supportedCandidateBrandKeys,
              {
                ...options,
                disableDefaultNamePrefix: true,
              },
            );

          if (broadKeywordFallbackMenu) {
            matchLogs.push({
              candidateIndex,
              candidate: {
                name: candidate.name,
                brand: candidate.brand,
                category: candidate.category,
              },
              source: 'keyword_fallback',
              menuId: broadKeywordFallbackMenu.id,
              menuName: stripPublicMenuSourcePrefix(
                broadKeywordFallbackMenu.name,
              ),
              menuBrand: broadKeywordFallbackMenu.brand ?? null,
            });
            return broadKeywordFallbackMenu;
          }
        }

        matchLogs.push({
          candidateIndex,
          candidate: {
            name: candidate.name,
            brand: candidate.brand,
            category: candidate.category,
          },
          source: 'none',
          menuId: null,
          menuName: null,
          menuBrand: null,
        });

        return null;
      },
    );

    matchLogs.sort((a, b) => a.candidateIndex - b.candidateIndex);
    console.log('[CHAT] Gemini candidate DB matches', {
      matches: matchLogs.map(({ candidateIndex, ...log }) => log),
    });
    timing?.mark('gemini_generic_candidate_match_details_logged', {
      matches: matchLogs.map(({ candidateIndex, ...log }) => log),
    });

    return mergeMenusById(
      matchedMenus.filter((menu): menu is MenuEntity => !!menu),
    ).slice(0, this.getGeminiGenericMenuMatchedMenuLimit());
  }

  async matchGenericMenuCandidatesToFeedbackMenus(
    userId: number,
    genericCandidates: GenericMenuCandidate[],
    intent: ParsedChatIntent,
    timing?: ChatTimingLogger,
    options: GenericMenuCandidateMatchOptions = {},
  ): Promise<Array<{ inputMenuName: string; menu: MenuEntity }>> {
    const preferredRefinedSaltMenu = genericCandidates.some((candidate) =>
      isGenericPlainSaltName(candidate.name),
    )
      ? ((
          await this.chatRecommendationCandidateFinder.getMenusByIds(userId, [
            PREFERRED_REFINED_SALT_MENU_ID,
          ])
        )[0] ?? null)
      : null;

    if (
      options.skipVectorSearch ||
      !this.chatRecommendationCandidateFinder.isVectorSearchEnabled() ||
      !this.menuVectorService
    ) {
      // 가벼운 공용 메뉴 캐시(+ 내 메뉴)로 점수를 매기고, 고른 메뉴만 MenuEntity로 읽는다.
      const candidateMenus =
        await this.foodImageMenuCatalog.getCandidateMenus(userId);

      if (candidateMenus.length === 0) {
        return [];
      }

      const useRefinedSalt = (candidate: GenericMenuCandidate) =>
        isGenericPlainSaltName(candidate.name) && !!preferredRefinedSaltMenu;
      const selectedMenuIds = genericCandidates.map((candidate) =>
        useRefinedSalt(candidate)
          ? null
          : (this.findMostSimilarGenericCandidateMenu(candidate, candidateMenus)
              ?.id ?? null),
      );
      const selectedMenus =
        await this.chatRecommendationCandidateFinder.getMenusByIds(
          userId,
          Array.from(
            new Set(selectedMenuIds.filter((id): id is number => id !== null)),
          ),
        );
      const selectedMenuMap = new Map(
        selectedMenus.map((menu) => [menu.id, menu]),
      );

      return genericCandidates
        .map((candidate, index) => {
          const selectedMenuId = selectedMenuIds[index];
          const menu = useRefinedSalt(candidate)
            ? preferredRefinedSaltMenu
            : selectedMenuId === null
              ? null
              : selectedMenuMap.get(selectedMenuId);

          return menu
            ? {
                inputMenuName: candidate.name,
                menu,
              }
            : null;
        })
        .filter(
          (
            item,
          ): item is {
            inputMenuName: string;
            menu: MenuEntity;
          } => !!item,
        );
    }

    const menuVectorService = this.menuVectorService;
    const matchLogs: Array<{
      candidateIndex: number;
      candidate: Pick<GenericMenuCandidate, 'name' | 'brand' | 'category'>;
      source: 'vector' | 'keyword_fallback' | 'none';
      menuId: number | null;
      menuName: string | null;
      menuBrand: string | null;
    }> = [];
    const supportedCandidateBrandKeys =
      await this.getSupportedGenericCandidateBrandKeys(
        userId,
        genericCandidates,
      );
    const matchedPairs = await mapWithConcurrency(
      genericCandidates.map((candidate, candidateIndex) => ({
        candidate,
        candidateIndex,
      })),
      this.getGeminiGenericMenuVectorConcurrency(),
      async ({ candidate, candidateIndex }) => {
        if (
          isGenericPlainSaltName(candidate.name) &&
          preferredRefinedSaltMenu
        ) {
          matchLogs.push({
            candidateIndex,
            candidate: {
              name: candidate.name,
              brand: candidate.brand,
              category: candidate.category,
            },
            source: 'keyword_fallback',
            menuId: preferredRefinedSaltMenu.id,
            menuName: stripPublicMenuSourcePrefix(
              preferredRefinedSaltMenu.name,
            ),
            menuBrand: preferredRefinedSaltMenu.brand ?? null,
          });

          return {
            inputMenuName: candidate.name,
            menu: preferredRefinedSaltMenu,
          };
        }

        let forcedVectorFallbackMenu: MenuEntity | null = null;
        const brandFilters =
          this.chatRecommendationCandidateFinder.hasBrandIntent(intent)
            ? this.getGenericCandidateVectorBrands(
                candidate,
                supportedCandidateBrandKeys,
              )
            : null;
        const shouldUseDefaultScope =
          !this.chatRecommendationCandidateFinder.hasBrandIntent(intent) ||
          this.shouldUseDefaultGenericCandidateMenuScope(
            candidate,
            supportedCandidateBrandKeys,
          );
        const exactFallbackMenu =
          await this.findGenericCandidateMenuByKeywordFallback(
            userId,
            candidate,
            intent,
            supportedCandidateBrandKeys,
            {
              exactOnly: true,
            },
          );

        if (exactFallbackMenu) {
          matchLogs.push({
            candidateIndex,
            candidate: {
              name: candidate.name,
              brand: candidate.brand,
              category: candidate.category,
            },
            source: 'keyword_fallback',
            menuId: exactFallbackMenu.id,
            menuName: stripPublicMenuSourcePrefix(exactFallbackMenu.name),
            menuBrand: exactFallbackMenu.brand ?? null,
          });

          return {
            inputMenuName: candidate.name,
            menu: exactFallbackMenu,
          };
        }

        const matchByVector = async (
          useDefaultPrefix: boolean,
          vectorBrandFilters: string[] | null = brandFilters,
        ) => {
          const vectorResults = await searchMenusByTextOrThrowVectorFailure(
            menuVectorService,
            this.buildSingleGenericCandidateVectorQuery(candidate, intent),
            {
              userId,
              limit: this.getGeminiGenericMenuPerCandidateLimit(),
              brands: vectorBrandFilters,
              category: null,
              namePrefix:
                useDefaultPrefix && shouldUseDefaultScope
                  ? DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX
                  : null,
              maxCalories: intent.nutrition_constraints.max_calories,
              minProtein: intent.nutrition_constraints.min_protein,
            },
          );
          const menuIds = vectorResults.map((result) => result.menuId);
          const vectorMenus =
            await this.chatRecommendationCandidateFinder.getMenusByIds(
              userId,
              menuIds,
            );
          if (
            options.forceBestVectorMatch &&
            vectorMenus.length > 0 &&
            (!forcedVectorFallbackMenu || !useDefaultPrefix)
          ) {
            forcedVectorFallbackMenu = vectorMenus[0];
          }
          const rematchResult =
            await this.rematchGenericCandidateMenuWithGemini(
              candidate,
              vectorMenus,
              timing,
              'feedback',
            );

          if (rematchResult.completed) {
            return rematchResult.menu;
          }

          return this.findMostSimilarGenericCandidateMenuAboveThreshold(
            candidate,
            vectorMenus,
            25,
          );
        };

        const matchedMenu =
          (await matchByVector(true)) ??
          (brandFilters && brandFilters.length > 0
            ? await matchByVector(true, null)
            : null);

        if (matchedMenu) {
          matchLogs.push({
            candidateIndex,
            candidate: {
              name: candidate.name,
              brand: candidate.brand,
              category: candidate.category,
            },
            source: 'vector',
            menuId: matchedMenu.id,
            menuName: stripPublicMenuSourcePrefix(matchedMenu.name),
            menuBrand: matchedMenu.brand ?? null,
          });

          return {
            inputMenuName: candidate.name,
            menu: matchedMenu,
          };
        }

        const keywordFallbackMenu =
          await this.findGenericCandidateMenuByKeywordFallback(
            userId,
            candidate,
            intent,
            supportedCandidateBrandKeys,
          );

        if (keywordFallbackMenu) {
          matchLogs.push({
            candidateIndex,
            candidate: {
              name: candidate.name,
              brand: candidate.brand,
              category: candidate.category,
            },
            source: 'keyword_fallback',
            menuId: keywordFallbackMenu.id,
            menuName: stripPublicMenuSourcePrefix(keywordFallbackMenu.name),
            menuBrand: keywordFallbackMenu.brand ?? null,
          });

          return {
            inputMenuName: candidate.name,
            menu: keywordFallbackMenu,
          };
        }

        if (shouldUseDefaultScope) {
          const broadVectorMatchedMenu =
            (await matchByVector(false)) ??
            (brandFilters && brandFilters.length > 0
              ? await matchByVector(false, null)
              : null);

          if (broadVectorMatchedMenu) {
            matchLogs.push({
              candidateIndex,
              candidate: {
                name: candidate.name,
                brand: candidate.brand,
                category: candidate.category,
              },
              source: 'vector',
              menuId: broadVectorMatchedMenu.id,
              menuName: stripPublicMenuSourcePrefix(
                broadVectorMatchedMenu.name,
              ),
              menuBrand: broadVectorMatchedMenu.brand ?? null,
            });

            return {
              inputMenuName: candidate.name,
              menu: broadVectorMatchedMenu,
            };
          }

          const broadKeywordFallbackMenu =
            await this.findGenericCandidateMenuByKeywordFallback(
              userId,
              candidate,
              intent,
              supportedCandidateBrandKeys,
              {
                disableDefaultNamePrefix: true,
              },
            );

          if (broadKeywordFallbackMenu) {
            matchLogs.push({
              candidateIndex,
              candidate: {
                name: candidate.name,
                brand: candidate.brand,
                category: candidate.category,
              },
              source: 'keyword_fallback',
              menuId: broadKeywordFallbackMenu.id,
              menuName: stripPublicMenuSourcePrefix(
                broadKeywordFallbackMenu.name,
              ),
              menuBrand: broadKeywordFallbackMenu.brand ?? null,
            });

            return {
              inputMenuName: candidate.name,
              menu: broadKeywordFallbackMenu,
            };
          }
        }

        if (options.forceBestVectorMatch && forcedVectorFallbackMenu) {
          matchLogs.push({
            candidateIndex,
            candidate: {
              name: candidate.name,
              brand: candidate.brand,
              category: candidate.category,
            },
            source: 'vector',
            menuId: forcedVectorFallbackMenu.id,
            menuName: stripPublicMenuSourcePrefix(
              forcedVectorFallbackMenu.name,
            ),
            menuBrand: forcedVectorFallbackMenu.brand ?? null,
          });

          return {
            inputMenuName: candidate.name,
            menu: forcedVectorFallbackMenu,
          };
        }

        matchLogs.push({
          candidateIndex,
          candidate: {
            name: candidate.name,
            brand: candidate.brand,
            category: candidate.category,
          },
          source: 'none',
          menuId: null,
          menuName: null,
          menuBrand: null,
        });

        return null;
      },
    ).catch((error: unknown) => {
      // 벡터 검색 실패만 잡는다. 그 밖의 오류는 지금처럼 그대로 던진다(#39).
      if (!(error instanceof VectorSearchFailedError)) {
        throw error;
      }

      console.warn(
        '[CHAT] feedback menu vector match failed, fallback to local match',
        { message: error.message },
      );
      timing?.mark('gemini_feedback_candidate_vector_match_failed');

      return null;
    });

    if (!matchedPairs) {
      // 후보 하나라도 벡터 검색이 실패하면 전체를 벡터를 끈 경로로 다시 매칭한다(음식 사진 D와 같은 방식).
      return await this.matchGenericMenuCandidatesToFeedbackMenus(
        userId,
        genericCandidates,
        intent,
        timing,
        { ...options, skipVectorSearch: true },
      );
    }

    matchLogs.sort((a, b) => a.candidateIndex - b.candidateIndex);
    console.log('[CHAT] Gemini feedback candidate DB matches', {
      matches: matchLogs.map(({ candidateIndex, ...log }) => log),
    });
    timing?.mark('gemini_feedback_candidate_match_details_logged', {
      matches: matchLogs.map(({ candidateIndex, ...log }) => log),
    });

    const seenMenuIds = new Set<number>();

    return matchedPairs
      .filter(
        (
          item,
        ): item is {
          inputMenuName: string;
          menu: MenuEntity;
        } => !!item,
      )
      .filter(({ menu }) => {
        if (seenMenuIds.has(menu.id)) {
          return false;
        }

        seenMenuIds.add(menu.id);
        return true;
      })
      .slice(0, this.getGeminiGenericMenuMatchedMenuLimit());
  }

  private async rematchGenericCandidateMenuWithGemini(
    candidate: GenericMenuCandidate,
    menus: MenuEntity[],
    timing?: ChatTimingLogger,
    context: 'recommendation' | 'feedback' = 'recommendation',
  ): Promise<GenericMenuCandidateRematchResult> {
    const candidateMenus = mergeMenusById(menus).slice(
      0,
      this.getGeminiGenericMenuRematchCandidateLimit(),
    );

    if (candidateMenus.length === 0) {
      return { completed: false, menu: null };
    }

    const candidateMenuMap = new Map(
      candidateMenus.map((menu) => [menu.id, menu]),
    );
    const prompt = `
Gemini가 만든 음식 후보와 서버가 찾은 DB 후보 메뉴를 비교해 가장 같은 메뉴 하나를 골라줘.
반드시 JSON object만 반환하고 코드펜스는 쓰지 마.

판단 규칙:
- 반환 가능한 menu_id는 DB 후보 목록 안에 있는 값만 가능해
- 같은 음식/제품이라고 보기 어려우면 menu_id는 null로 반환해
- 원본 후보의 음식명, 제품명, 맛, 조리 방식, 형태를 가장 우선 비교해
- 브랜드는 보조 정보야. 후보 브랜드가 추정값일 수 있으니, 메뉴명/제품명/맛이 더 정확히 일치하면 브랜드가 달라도 선택할 수 있어
- 단, 후보 브랜드와 DB 브랜드가 모두 명확하고 메뉴명도 비슷한 후보가 여러 개면 같은 브랜드를 우선해
- 원본 후보가 소스, 음료, 단일 재료, 과일, 밥처럼 단순 음식이면 그 재료/음식을 포함한 별도 요리는 불일치로 봐
- 예: 케첩 -> 소시지 케첩볶음은 불일치
- 예: 귤 -> 귤차는 불일치
- 예: 밥 -> 국밥은 불일치
- 예: 계란/달걀/삶은 달걀 -> 계란빵은 불일치
- 예: 더단백 민트초코 -> 더단백드링크민트초코는 일치에 가깝고, 더단백 밸런스 로우슈거는 불일치에 가까워
- 예: 부채살 스테이크 -> 부채살스테이크(샐러드), 부채살스테이크(포케)는 샐러드/포케 맥락이 없으면 불일치에 가까워

Gemini 후보:
${JSON.stringify({
  name: candidate.name,
  original_name: candidate.originalName,
  brand: candidate.brand,
  category: candidate.category,
})}

DB 후보 목록:
${JSON.stringify(
  candidateMenus.map((menu) => ({
    menu_id: menu.id,
    menu_name: stripPublicMenuSourcePrefix(menu.name),
    raw_menu_name: menu.name,
    brand: menu.brand ?? null,
    category: menu.category ?? null,
    weight: menu.weight ?? null,
    calories: menu.calories ?? null,
  })),
)}

반환 shape:
{
  "menu_id": 123 또는 null
}
`.trim();

    try {
      const data = await this.chatGeminiCaller.callGeminiJson(prompt, {
        context: `generic-menu-rematch:${context}`,
        timeoutMs: this.getGeminiGenericMenuRematchTimeoutMs(),
      });
      const selectedMenuId =
        data?.menu_id === null || data?.menu_id === undefined
          ? null
          : Number(data.menu_id);
      const selectedMenu =
        Number.isInteger(selectedMenuId) && selectedMenuId !== null
          ? (candidateMenuMap.get(selectedMenuId) ?? null)
          : null;

      console.log('[CHAT] Gemini generic candidate rematch', {
        context,
        candidate: {
          name: candidate.name,
          originalName: candidate.originalName,
          brand: candidate.brand,
          category: candidate.category,
        },
        dbCandidates: candidateMenus.map((menu) => ({
          menuId: menu.id,
          menuName: stripPublicMenuSourcePrefix(menu.name),
          menuBrand: menu.brand ?? null,
        })),
        selectedMenuId: selectedMenu?.id ?? null,
      });
      timing?.mark('gemini_generic_candidate_rematch_completed', {
        context,
        candidateName: candidate.name,
        candidateCount: candidateMenus.length,
        selectedMenuId: selectedMenu?.id ?? null,
      });

      return {
        completed: true,
        menu: selectedMenu,
      };
    } catch (error) {
      console.log('[CHAT] Gemini generic candidate rematch skipped', {
        context,
        candidate: {
          name: candidate.name,
          originalName: candidate.originalName,
          brand: candidate.brand,
          category: candidate.category,
        },
        message:
          error instanceof Error
            ? error.message
            : 'Unknown Gemini rematch error',
      });
      timing?.mark('gemini_generic_candidate_rematch_failed', {
        context,
        candidateName: candidate.name,
        candidateCount: candidateMenus.length,
      });

      return { completed: false, menu: null };
    }
  }

  private async findGenericCandidateMenuByKeywordFallback(
    userId: number,
    candidate: GenericMenuCandidate,
    intent: ParsedChatIntent,
    supportedCandidateBrandKeys: Set<string>,
    options: GenericMenuCandidateMatchOptions = {},
  ): Promise<MenuEntity | null> {
    const candidateName = asNonEmptyString(candidate.name);

    if (!candidateName) {
      return null;
    }

    const brandFilters = this.chatRecommendationCandidateFinder.hasBrandIntent(
      intent,
    )
      ? this.getGenericCandidateVectorBrands(
          candidate,
          supportedCandidateBrandKeys,
        )
      : null;
    const searchNames = this.getGenericCandidateSearchNames(candidate);
    const exactCandidateNames = searchNames.flatMap((searchName) =>
      this.getExactGenericCandidateMenuNames(searchName),
    );
    let normalizedExactFallbackMenu: MenuEntity | null = null;

    for (const searchName of searchNames) {
      normalizedExactFallbackMenu =
        await this.findGenericCandidateMenuByNormalizedExactName(
          userId,
          searchName,
          intent,
          candidate,
          supportedCandidateBrandKeys,
          options,
        );

      if (normalizedExactFallbackMenu) {
        break;
      }
    }

    if (normalizedExactFallbackMenu) {
      return normalizedExactFallbackMenu;
    }

    const buildFallbackQuery = (matchMode: 'exact' | 'contains') => {
      const builder = this.menuRepository
        .createQueryBuilder('menu')
        .leftJoinAndSelect('menu.user', 'user')
        .where(
          new Brackets((qb) => {
            qb.where('user.id IS NULL').orWhere('user.id = :userId', {
              userId,
            });
          }),
        )
        .andWhere('menu.is_deleted = :isDeleted', { isDeleted: 0 });

      if (matchMode === 'exact') {
        builder.andWhere(
          ...inIgnoreCase(
            'menu.name',
            'exactCandidateNames',
            exactCandidateNames,
          ),
        );
      }

      if (matchMode === 'contains') {
        builder.andWhere(
          new Brackets((qb) => {
            searchNames.forEach((searchName, index) => {
              const condition = containsIgnoreCase(
                'menu.name',
                `candidateName${index}`,
                `%${searchName}%`,
              );

              if (index === 0) {
                qb.where(...condition);
                return;
              }

              qb.orWhere(...condition);
            });
          }),
        );
      }

      if (
        !options.disableDefaultNamePrefix &&
        (!this.chatRecommendationCandidateFinder.hasBrandIntent(intent) ||
          this.shouldUseDefaultGenericCandidateMenuScope(
            candidate,
            supportedCandidateBrandKeys,
          ))
      ) {
        builder.andWhere(
          ...startsWithIgnoreCase(
            'menu.name',
            'defaultMenuNamePrefix',
            `${likeLiteral(DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX)}%`,
          ),
        );
      }

      if (brandFilters && brandFilters.length > 0) {
        builder.andWhere(
          new Brackets((qb) => {
            brandFilters.forEach((brand, index) => {
              const condition = containsIgnoreCase(
                'menu.brand',
                `fallbackBrand${index}`,
                `%${brand}%`,
              );

              if (index === 0) {
                qb.where(...condition);
                return;
              }

              qb.orWhere(...condition);
            });
          }),
        );
      }

      if (intent.nutrition_constraints.max_calories != null) {
        builder.andWhere('menu.calories <= :fallbackMaxCalories', {
          fallbackMaxCalories: intent.nutrition_constraints.max_calories,
        });
      }
      if (intent.nutrition_constraints.min_protein != null) {
        builder.andWhere('menu.protein >= :fallbackMinProtein', {
          fallbackMinProtein: intent.nutrition_constraints.min_protein,
        });
      }

      return builder.orderBy('menu.id', 'ASC').take(20);
    };

    let fallbackMenus = await buildFallbackQuery('exact').getMany();
    if (fallbackMenus.length === 0 && !options.exactOnly) {
      fallbackMenus = await buildFallbackQuery('contains').getMany();
    }
    const candidates = fallbackMenus.sort((left, right) => {
      const leftExact = this.isExactGenericCandidateMenuMatch(
        candidateName,
        left.name,
      )
        ? 0
        : 1;
      const rightExact = this.isExactGenericCandidateMenuMatch(
        candidateName,
        right.name,
      )
        ? 0
        : 1;

      if (leftExact !== rightExact) {
        return leftExact - rightExact;
      }

      return (
        stripPublicMenuSourcePrefix(left.name).length -
        stripPublicMenuSourcePrefix(right.name).length
      );
    });

    return findMostSimilarMenuAboveThreshold(candidateName, candidates, 20);
  }

  private getGenericCandidateSearchNames(
    candidate: GenericMenuCandidate,
  ): string[] {
    return Array.from(
      new Set(
        [candidate.name, candidate.originalName]
          .map((value) => asNonEmptyString(value))
          .filter((value): value is string => !!value),
      ),
    );
  }

  private async findGenericCandidateMenuByNormalizedExactName(
    userId: number,
    candidateName: string,
    intent: ParsedChatIntent,
    candidate: GenericMenuCandidate,
    supportedCandidateBrandKeys: Set<string>,
    options: GenericMenuCandidateMatchOptions = {},
  ): Promise<MenuEntity | null> {
    const normalizedCandidateName = normalizeMenuMatchText(candidateName);

    if (!normalizedCandidateName) {
      return null;
    }

    const brandFilters = this.chatRecommendationCandidateFinder.hasBrandIntent(
      intent,
    )
      ? this.getGenericCandidateVectorBrands(
          candidate,
          supportedCandidateBrandKeys,
        )
      : null;
    const normalizedMenuNameExpression =
      buildNormalizedMenuNameSqlExpression('menu');

    const shouldUseDefaultPrefix =
      !options.disableDefaultNamePrefix &&
      (!this.chatRecommendationCandidateFinder.hasBrandIntent(intent) ||
        this.shouldUseDefaultGenericCandidateMenuScope(
          candidate,
          supportedCandidateBrandKeys,
        ));

    const queryNormalizedExact = async (useDefaultPrefix: boolean) => {
      const builder = this.menuRepository
        .createQueryBuilder('menu')
        .leftJoinAndSelect('menu.user', 'user')
        .where(
          new Brackets((qb) => {
            qb.where('user.id IS NULL').orWhere('user.id = :userId', {
              userId,
            });
          }),
        )
        .andWhere('menu.is_deleted = :isDeleted', { isDeleted: 0 })
        .andWhere(
          `${normalizedMenuNameExpression} = :normalizedCandidateName`,
          {
            normalizedCandidateName,
          },
        );

      if (useDefaultPrefix) {
        builder.andWhere(
          ...startsWithIgnoreCase(
            'menu.name',
            'defaultMenuNamePrefix',
            `${likeLiteral(DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX)}%`,
          ),
        );
      }

      if (brandFilters && brandFilters.length > 0) {
        builder.andWhere(
          new Brackets((qb) => {
            brandFilters.forEach((brand, index) => {
              const condition = containsIgnoreCase(
                'menu.brand',
                `normalizedFallbackBrand${index}`,
                `%${brand}%`,
              );

              if (index === 0) {
                qb.where(...condition);
                return;
              }

              qb.orWhere(...condition);
            });
          }),
        );
      }

      if (intent.nutrition_constraints.max_calories != null) {
        builder.andWhere('menu.calories <= :normalizedFallbackMaxCalories', {
          normalizedFallbackMaxCalories:
            intent.nutrition_constraints.max_calories,
        });
      }
      if (intent.nutrition_constraints.min_protein != null) {
        builder.andWhere('menu.protein >= :normalizedFallbackMinProtein', {
          normalizedFallbackMinProtein:
            intent.nutrition_constraints.min_protein,
        });
      }

      return await builder
        .orderBy('CHAR_LENGTH(menu.name)', 'ASC')
        .addOrderBy('menu.id', 'ASC')
        .getOne();
    };

    const defaultScopedMenu = shouldUseDefaultPrefix
      ? await queryNormalizedExact(true)
      : null;

    if (defaultScopedMenu) {
      return defaultScopedMenu;
    }

    return await queryNormalizedExact(false);
  }

  private getExactGenericCandidateMenuNames(candidateName: string): string[] {
    return Array.from(
      new Set([
        candidateName,
        `${DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX} ${candidateName}`,
        `(식약처_가공) ${candidateName}`,
      ]),
    );
  }

  private isExactGenericCandidateMenuMatch(
    candidateName: string,
    menuName: string,
  ): boolean {
    return (
      normalizeMenuMatchText(stripPublicMenuSourcePrefix(menuName)) ===
      normalizeMenuMatchText(candidateName)
    );
  }

  private getGenericCandidateVectorBrands(
    candidate: GenericMenuCandidate,
    supportedCandidateBrandKeys: Set<string>,
  ): string[] | null {
    const candidateBrand = asNonEmptyString(candidate.brand);
    const candidateBrandKey = candidateBrand
      ? normalizeCompactText(candidateBrand)
      : null;

    if (
      !candidateBrand ||
      !supportedCandidateBrandKeys.has(candidateBrandKey ?? '')
    ) {
      return null;
    }

    return [candidateBrand];
  }

  private async getSupportedGenericCandidateBrandKeys(
    userId: number,
    genericCandidates: GenericMenuCandidate[],
  ): Promise<Set<string>> {
    const candidateBrands = Array.from(
      new Set(
        genericCandidates
          .map((candidate) => asNonEmptyString(candidate.brand))
          .filter((brand): brand is string => !!brand),
      ),
    );

    if (candidateBrands.length === 0) {
      return new Set();
    }

    const matchedBrands =
      await this.chatRecommendationCandidateFinder.findMatchedMenuBrands(
        userId,
        candidateBrands,
      );

    return new Set(matchedBrands.map((brand) => normalizeCompactText(brand)));
  }

  private shouldUseDefaultGenericCandidateMenuScope(
    candidate: GenericMenuCandidate,
    supportedCandidateBrandKeys: Set<string>,
  ): boolean {
    const candidateBrand = asNonEmptyString(candidate.brand);

    if (!candidateBrand) {
      return true;
    }

    return !supportedCandidateBrandKeys.has(
      normalizeCompactText(candidateBrand),
    );
  }

  // 벡터를 끈 경로와 메뉴판 벡터 오류 대체 경로(#39)의 로컬 매칭.
  // 가벼운 공용 메뉴 캐시로 점수를 매기고, 고른 메뉴(중복 제거 후 최대 개수)만 MenuEntity로 읽는다(#52).
  async matchGenericMenuCandidatesToDbMenusLocally(
    userId: number,
    genericCandidates: GenericMenuCandidate[],
  ): Promise<MenuEntity[]> {
    const candidateMenus =
      await this.getDefaultScopedCatalogCandidateMenus(userId);

    if (candidateMenus.length === 0) {
      return [];
    }

    const matchedMenuIds = genericCandidates
      .map(
        (candidate) =>
          this.findMostSimilarGenericCandidateMenu(candidate, candidateMenus)
            ?.id ?? null,
      )
      .filter((menuId): menuId is number => menuId !== null);
    // Set은 처음 넣은 순서를 지키므로 예전 mergeMenusById(첫 항목 유지)와 같은 순서다.
    // getMenusByIds는 id 순서를 지키고 캐시를 읽은 뒤 지워진 메뉴를 빼므로, 개수 제한은 읽은 뒤에 건다.
    // 지워진 메뉴를 고른 후보는 다음 순위 메뉴로 바꾸지 않고 빠진다(캐시 TTL 안에서만 생긴다).
    const menus = await this.chatRecommendationCandidateFinder.getMenusByIds(
      userId,
      Array.from(new Set(matchedMenuIds)),
    );

    return menus.slice(0, this.getGeminiGenericMenuMatchedMenuLimit());
  }

  private findMostSimilarGenericCandidateMenu<T extends SimilarityMenu>(
    candidate: GenericMenuCandidate,
    menus: T[],
  ): T | null {
    return (
      this.getGenericCandidateSearchNames(candidate)
        .map((searchName) => findMostSimilarMenu(searchName, menus))
        .find((menu): menu is T => !!menu) ?? null
    );
  }

  private findMostSimilarGenericCandidateMenuAboveThreshold(
    candidate: GenericMenuCandidate,
    menus: MenuEntity[],
    threshold: number,
  ): MenuEntity | null {
    return (
      this.getGenericCandidateSearchNames(candidate)
        .map((searchName) =>
          findMostSimilarMenuAboveThreshold(searchName, menus, threshold),
        )
        .find((menu): menu is MenuEntity => !!menu) ?? null
    );
  }

  private buildSingleGenericCandidateVectorQuery(
    candidate: GenericMenuCandidate,
    intent: ParsedChatIntent,
  ): string {
    return [
      `추천 후보 음식명: ${candidate.name}`,
      candidate.originalName
        ? `사용자 원문 후보명: ${candidate.originalName}`
        : null,
      candidate.brand ? `후보 브랜드/매장: ${candidate.brand}` : null,
      candidate.category ? `후보 카테고리: ${candidate.category}` : null,
      '이 후보와 같은 음식명/대표 음식만 DB에서 찾는다.',
      '재료가 비슷해도 조리 방식이나 음식 종류가 다르면 제외한다.',
      '예: 삼겹살 후보는 삼겹살/삼겹살구이를 우선하고 돼지고기 수육, 제육, 김치찌개는 제외한다.',
      '예: 샤브샤브 후보는 샤브샤브를 우선하고 다른 국물요리나 찌개는 제외한다.',
      '예: 중국집 후보는 짜장면/짬뽕 같은 대표 중식 식사 메뉴를 우선한다.',
      intent.desired_category ? `카테고리: ${intent.desired_category}` : null,
      intent.amount_preference
        ? `식사량 선호: ${this.chatRecommendationCandidateFinder.toAmountPreferenceText(intent.amount_preference)}`
        : null,
      intent.nutrition_focus.length > 0
        ? `영양 포커스: ${intent.nutrition_focus.join(', ')}`
        : null,
    ]
      .filter((value): value is string => !!value)
      .join('\n');
  }

  // 로컬 매칭의 기본 범위 후보: 공용 메뉴 캐시(FoodImageMenuCatalog) + 내 개인 메뉴 중
  // 이름이 `(식약처_음식)`으로 시작하는 메뉴. 예전에는 같은 조건(`name LIKE '(식약처_음식)%'`)을
  // 요청마다 MySQL에서 MenuEntity 전체로 읽었다. 벡터 장애 때 요청이 몰리면 EC2 메모리가
  // 버티지 못할 수 있어 이미 있는 캐시를 쓴다(#52 결정). SQL을 쓰지 않게 되어 옛 이름 getSqlDefaultScopedCandidateMenus를 바꿨다(#59 결정).
  // 돌려주는 원소는 캐시와 공유하므로 수정하지 않는다.
  private async getDefaultScopedCatalogCandidateMenus(
    userId: number,
  ): Promise<FoodImageMenuCandidate[]> {
    const menus = await this.foodImageMenuCatalog.getCandidateMenus(userId);

    return menus.filter((menu) =>
      menu.name.startsWith(DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX),
    );
  }

  getGeminiGenericMenuCandidateLimit(): number {
    const parsed = Number(
      process.env.GEMINI_GENERIC_MENU_CANDIDATE_LIMIT ?? 10,
    );

    if (!Number.isFinite(parsed)) {
      return 10;
    }

    return Math.max(1, Math.min(Math.floor(parsed), 10));
  }

  private getGeminiGenericMenuMatchedMenuLimit(): number {
    const parsed = Number(
      process.env.GEMINI_GENERIC_MENU_MATCHED_MENU_LIMIT ?? 10,
    );

    if (!Number.isFinite(parsed)) {
      return 10;
    }

    return Math.max(1, Math.min(Math.floor(parsed), 10));
  }

  private getGeminiGenericMenuPerCandidateLimit(): number {
    const parsed = Number(
      process.env.GEMINI_GENERIC_MENU_PER_CANDIDATE_LIMIT ?? 8,
    );

    if (!Number.isFinite(parsed)) {
      return 8;
    }

    return Math.max(3, Math.min(Math.floor(parsed), 20));
  }

  private getGeminiGenericMenuRematchCandidateLimit(): number {
    const parsed = Number(
      process.env.GEMINI_GENERIC_MENU_REMATCH_CANDIDATE_LIMIT ?? 8,
    );

    if (!Number.isFinite(parsed)) {
      return 8;
    }

    return Math.max(3, Math.min(Math.floor(parsed), 20));
  }

  private getGeminiGenericMenuRematchTimeoutMs(): number {
    const parsed = Number(
      process.env.GEMINI_GENERIC_MENU_REMATCH_TIMEOUT_MS ?? 12000,
    );

    if (!Number.isFinite(parsed)) {
      return 12000;
    }

    return Math.max(3000, Math.min(Math.floor(parsed), 45000));
  }

  private getGeminiGenericMenuVectorConcurrency(): number {
    const parsed = Number(
      process.env.GEMINI_GENERIC_MENU_VECTOR_CONCURRENCY ?? 4,
    );

    if (!Number.isFinite(parsed)) {
      return 4;
    }

    return Math.max(1, Math.min(Math.floor(parsed), 8));
  }

  normalizeGenericMenuCandidate(
    candidate: unknown,
  ): GenericMenuCandidate | null {
    if (!candidate || typeof candidate !== 'object') {
      return null;
    }

    const source = candidate as {
      food_name?: unknown;
      name?: unknown;
      original_name?: unknown;
      originalName?: unknown;
      brand?: unknown;
      category?: unknown;
    };
    const rawName =
      asNonEmptyString(source.food_name) ?? asNonEmptyString(source.name);
    const name = normalizeGenericMenuCandidateName(rawName);
    const rawOriginalName =
      asNonEmptyString(source.original_name) ??
      asNonEmptyString(source.originalName);
    const originalName = normalizeGenericMenuCandidateName(rawOriginalName);

    if (!name || !isValidGenericMenuCandidateName(name)) {
      return null;
    }

    return {
      name,
      originalName:
        originalName &&
        originalName !== name &&
        isValidGenericMenuCandidateName(originalName)
          ? originalName
          : null,
      brand: asNonEmptyString(source.brand),
      category: asNonEmptyString(source.category),
    };
  }
}
