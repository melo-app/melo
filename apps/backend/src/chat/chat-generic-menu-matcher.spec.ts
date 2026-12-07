import { ChatGenericMenuMatcher } from './chat-generic-menu-matcher';
import { ChatRecommendationCandidateFinder } from './chat-recommendation-candidate-finder';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatConversationMemory } from './chat-conversation-memory';
import { HttpGeminiClient } from '../gemini/http-gemini.client';
import {
  emptyIntentConditionGroup,
  emptyNutritionConstraints,
} from './chat-intent.util';

// 일반 메뉴 후보 매칭(묶음 11, #59에서 ChatService에서 옮김) provider 직접 테스트.
// 벡터 오류 대체·메뉴판 로컬 매칭은 ChatService 흐름과 함께 chat.service.vector-fallback.spec.ts·
// chat.service.menu-board-local-match.spec.ts에서 검사한다.
describe('ChatGenericMenuMatcher', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const createMatcher = () => {
    const chatGeminiCaller = new ChatGeminiCaller(
      new HttpGeminiClient({} as never),
    );
    const chatRecommendationCandidateFinder =
      new ChatRecommendationCandidateFinder({} as never);
    const matcher = new ChatGenericMenuMatcher(
      {} as never,
      chatGeminiCaller,
      new ChatConversationMemory(
        {} as never,
        {} as never,
        {} as never,
        chatGeminiCaller,
        {} as never,
      ),
      chatRecommendationCandidateFinder,
      {} as never,
    ) as any;

    return { matcher, chatRecommendationCandidateFinder };
  };

  // chat.service.spec.ts에서 옮긴 테스트(입력·기대값 그대로). spy 대상만 provider로 바꿨다.
  it('forces the best broad vector candidate for text meal records when rematching rejects every candidate', async () => {
    const { matcher, chatRecommendationCandidateFinder } = createMatcher();
    const defaultScopedMenu = {
      id: 1,
      name: '(식약처_음식) 국물떡볶이',
      brand: null,
    };
    const broadScopedMenu = {
      id: 2,
      name: '(식약처_가공) 떡볶이분말(냉동)',
      brand: '햇잎푸드',
    };
    matcher.menuVectorService = {
      searchMenusByText: jest.fn(
        (_query: string, options: { namePrefix: string | null }) =>
          Promise.resolve([
            {
              menuId: options.namePrefix
                ? defaultScopedMenu.id
                : broadScopedMenu.id,
            },
          ]),
      ),
    };
    jest
      .spyOn(chatRecommendationCandidateFinder, 'isVectorSearchEnabled')
      .mockReturnValue(true);
    jest
      .spyOn(matcher, 'getSupportedGenericCandidateBrandKeys')
      .mockResolvedValue(new Set());
    jest
      .spyOn(matcher, 'findGenericCandidateMenuByKeywordFallback')
      .mockResolvedValue(null);
    jest
      .spyOn(chatRecommendationCandidateFinder as any, 'getMenusByIds')
      .mockImplementation(async (_userId: number, menuIds: number[]) =>
        menuIds.map((menuId) =>
          menuId === broadScopedMenu.id ? broadScopedMenu : defaultScopedMenu,
        ),
      );
    jest
      .spyOn(matcher, 'rematchGenericCandidateMenuWithGemini')
      .mockResolvedValue({ completed: true, menu: null });

    const result = await matcher.matchGenericMenuCandidatesToFeedbackMenus(
      107,
      [
        {
          name: '엽땡분말',
          originalName: null,
          brand: '엽기떡볶이',
          category: '소스',
        },
      ],
      {
        normalized_request: '엽땡분말을 먹었어',
        meal_time: null,
        desired_brand: null,
        desired_category: null,
        nutrition_focus: [],
        amount_preference: null,
        keywords: ['엽땡분말'],
        include: emptyIntentConditionGroup(),
        exclude: emptyIntentConditionGroup(),
        nutrition_constraints: emptyNutritionConstraints(),
      },
      undefined,
      { forceBestVectorMatch: true },
    );

    expect(result).toEqual([
      {
        inputMenuName: '엽땡분말',
        menu: broadScopedMenu,
      },
    ]);
  });

  it('Gemini 후보를 정규화하고 이름이 없는 후보는 버린다', () => {
    const { matcher } = createMatcher();

    expect(
      matcher.normalizeGenericMenuCandidate({
        food_name: '  김치찌개 ',
        original_name: '김치찌개',
        brand: '',
        category: '찌개',
      }),
    ).toEqual({
      name: '김치찌개',
      originalName: null,
      brand: null,
      category: '찌개',
    });
    expect(matcher.normalizeGenericMenuCandidate({ brand: '맘스터치' })).toBe(
      null,
    );
    expect(matcher.normalizeGenericMenuCandidate(null)).toBe(null);
  });
});
