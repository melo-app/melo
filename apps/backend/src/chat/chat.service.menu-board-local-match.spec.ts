import { ChatService } from './chat.service';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatImageUploader } from './chat-image-uploader';
import { ChatUserRecordReader } from './chat-user-record-reader';
import { ChatConversationMemory } from './chat-conversation-memory';
import { ChatRecommendationCandidateFinder } from './chat-recommendation-candidate-finder';
import { ChatGenericMenuMatcher } from './chat-generic-menu-matcher';
import { ChatImageAnalyzer } from './chat-image-analyzer';
import { ChatManagementContextBuilder } from './chat-management-context-builder';
import { ChatRecommendationPresenter } from './chat-recommendation-presenter';
import { ChatMealFeedbackBuilder } from './chat-meal-feedback-builder';
import { HttpGeminiClient } from '../gemini/http-gemini.client';
import { FakeFileStorage } from '../storage/fake-file-storage';
import { FoodImageMenuCatalog } from '../food-image/food-image-menu-catalog';

// #52: 메뉴판 로컬 매칭(벡터를 끈 경로·벡터 오류 대체 경로)이 요청마다 `(식약처_음식)` 메뉴 전체를
// MySQL에서 읽지 않고 FoodImageMenuCatalog의 공용 메뉴 캐시를 쓰는지 확인한다.
// 캐시는 실제 FoodImageMenuCatalog이고, 그 저장소만 가짜로 바꿔 몇 번 읽는지 센다.

type MenuRow = {
  ownerUserId: number | null;
  id: number;
  name: string;
  brand: string | null;
  category: string | null;
  weight: number | null;
  unit: number | null;
};

const USER_ID = 107;

const row = (
  id: number,
  name: string,
  ownerUserId: number | null = null,
): MenuRow => ({
  ownerUserId,
  id,
  name,
  brand: null,
  category: null,
  weight: 100,
  unit: 0,
});

// 접두어가 없는 메뉴(301·402)는 이름이 후보와 똑같아 점수가 가장 높지만, 기본 범위 밖이라 고르면 안 된다.
const MENU_ROWS = [
  row(101, '(식약처_음식) 김치찌개'),
  row(102, '(식약처_음식) 된장찌개'),
  row(103, '(식약처_음식) 비빔밥'),
  row(301, '김치찌개'),
  row(402, '비빔밥', USER_ID),
  row(501, '(식약처_음식) 비빔밥', 999),
];

const CANDIDATES = [
  { name: '김치찌개', originalName: null, brand: null, category: null },
  { name: '비빔밥', originalName: null, brand: null, category: null },
];

// FoodImageMenuCatalog가 쓰는 쿼리 빌더 체인만 흉내 낸다. where 조건으로 공용/개인 읽기를 구분한다.
const createCatalogRepository = () => {
  const loads: Array<'public' | 'personal'> = [];
  const repository = {
    createQueryBuilder: jest.fn(() => {
      let scope: 'public' | 'personal' = 'public';
      let userId: number | null = null;
      const qb: any = {
        leftJoin: () => qb,
        select: () => qb,
        where: (condition: string, params?: { userId?: number | null }) => {
          scope = condition === 'user.id IS NULL' ? 'public' : 'personal';
          userId = params?.userId ?? null;
          return qb;
        },
        andWhere: () => qb,
        orderBy: () => qb,
        getRawMany: async () => {
          loads.push(scope);
          return MENU_ROWS.filter((menu) =>
            scope === 'public'
              ? menu.ownerUserId === null
              : menu.ownerUserId === userId,
          );
        },
      };
      return qb;
    }),
  };

  return { repository, loads };
};

describe('ChatService 메뉴판 로컬 매칭 캐시 (#52)', () => {
  const envKeys = [
    'VECTOR_SEARCH_ENABLED',
    'GEMINI_GENERIC_MENU_MATCHED_MENU_LIMIT',
    'FOOD_IMAGE_PUBLIC_MENU_CACHE_TTL_MS',
  ] as const;
  const originalEnv = Object.fromEntries(
    envKeys.map((key) => [key, process.env[key]]),
  );

  afterEach(() => {
    jest.restoreAllMocks();
    envKeys.forEach((key) => {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    });
  });

  const createService = (menuVectorService?: unknown) => {
    const catalog = createCatalogRepository();
    // ChatService(와 #59에서 옮긴 추천 후보 조회·일반 메뉴 후보 매칭 provider, #60에서 옮긴 이미지 흐름 단계 provider)가
    // 직접 MySQL에서 메뉴를 읽으면 이 저장소가 불린다. 예전 전체 읽기가 여기였다. 네 곳에 같은 MenuEntity 저장소를 넣는다(ChatModule과 같음).
    const chatMenuRepository = { createQueryBuilder: jest.fn() };
    const chatGeminiCaller = new ChatGeminiCaller(
      new HttpGeminiClient({} as never),
    );
    const chatUserRecordReader = new ChatUserRecordReader(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const chatConversationMemory = new ChatConversationMemory(
      {} as never,
      {} as never,
      {} as never,
      chatGeminiCaller,
      chatUserRecordReader,
    );
    const foodImageMenuCatalog = new FoodImageMenuCatalog(
      catalog.repository as never,
    );
    const chatRecommendationCandidateFinder =
      new ChatRecommendationCandidateFinder(
        chatMenuRepository as never,
        menuVectorService as never,
      );
    const chatGenericMenuMatcher = new ChatGenericMenuMatcher(
      chatMenuRepository as never,
      chatGeminiCaller,
      chatConversationMemory,
      chatRecommendationCandidateFinder,
      foodImageMenuCatalog,
      menuVectorService as never,
    );
    const chatRecommendationPresenter = new ChatRecommendationPresenter(
      chatGeminiCaller,
      chatRecommendationCandidateFinder,
    );
    const service = new ChatService(
      {} as never,
      chatMenuRepository as never,
      {} as never,
      {} as never,
      chatGeminiCaller,
      chatUserRecordReader,
      new ChatImageUploader(new FakeFileStorage()),
      chatConversationMemory,
      chatRecommendationCandidateFinder,
      chatGenericMenuMatcher,
      foodImageMenuCatalog,
      new ChatImageAnalyzer(
        {} as never,
        chatMenuRepository as never,
        chatGeminiCaller,
        chatConversationMemory,
        chatGenericMenuMatcher,
        {} as never,
      ),
      new ChatManagementContextBuilder(
        {} as never,
        { find: jest.fn().mockResolvedValue([]) } as never,
        chatUserRecordReader,
      ),
      chatRecommendationPresenter,
      // 식단 피드백 흐름 provider(#67).
      new ChatMealFeedbackBuilder(
        {} as never,
        chatGeminiCaller,
        chatUserRecordReader,
        chatConversationMemory,
        chatGenericMenuMatcher,
        chatRecommendationPresenter,
      ),
    ) as any;

    // 고른 메뉴의 MenuEntity 읽기(id 지정, 최대 개수)만 막는다.
    const getMenusByIds = jest
      .spyOn(service.chatRecommendationCandidateFinder, 'getMenusByIds')
      .mockImplementation(async (_userId: number, menuIds: number[]) =>
        menuIds
          .map((menuId) => MENU_ROWS.find((menu) => menu.id === menuId))
          .filter(Boolean)
          .map((menu) => ({ ...menu, is_deleted: 0 })),
      );

    return {
      service,
      catalogLoads: catalog.loads,
      chatMenuRepository,
      getMenusByIds,
    };
  };

  const stubMenuBoardFlow = (service: any): jest.SpyInstance => {
    jest
      .spyOn(service.chatUserRecordReader, 'getRequiredUserInfo')
      .mockResolvedValue({ user: { id: USER_ID } });
    jest
      .spyOn(service.chatConversationMemory, 'getRecentChatContext')
      .mockResolvedValue({ messages: [] });
    jest
      .spyOn(service, 'buildGenericMenuCandidateUserContext')
      .mockResolvedValue({});
    jest
      .spyOn(
        service.chatImageAnalyzer,
        'generateMenuBoardCandidatePlanWithGemini',
      )
      .mockResolvedValue({
        introMessage: '메뉴판 소개',
        imageSummary: '한식 메뉴판',
        candidates: CANDIDATES,
      });
    jest
      .spyOn(service.chatImageUploader, 'uploadChatImage')
      .mockResolvedValue('https://example.com/menu-board.jpg');
    return jest
      .spyOn(service, 'recommendWithPreparedContext')
      .mockImplementation(async ({ candidateMenus }: any) => ({
        recommendations: candidateMenus.map((item: any) => ({
          menu_id: item.id,
        })),
      }));
  };

  it('벡터 오류 대체 경로를 여러 번 불러도 공용 메뉴 전체 읽기는 캐시 TTL 동안 한 번이다', async () => {
    process.env.VECTOR_SEARCH_ENABLED = 'true';
    delete process.env.FOOD_IMAGE_PUBLIC_MENU_CACHE_TTL_MS;
    const vectorError = Object.assign(new Error('embedding unavailable'), {
      status: 503,
    });
    const { service, catalogLoads, chatMenuRepository, getMenusByIds } =
      createService({
        searchMenusByText: jest.fn().mockRejectedValue(vectorError),
      });
    // 벡터 경로 앞단의 작은 조회(브랜드 키, 후보 이름 정확 일치)는 #39 테스트처럼 막는다.
    jest
      .spyOn(
        service.chatGenericMenuMatcher,
        'getSupportedGenericCandidateBrandKeys',
      )
      .mockResolvedValue(new Set());
    jest
      .spyOn(
        service.chatGenericMenuMatcher,
        'findGenericCandidateMenuByKeywordFallback',
      )
      .mockResolvedValue(null);
    const recommend = stubMenuBoardFlow(service);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const file = {
      size: 10,
      mimetype: 'image/jpeg',
      buffer: Buffer.from('menu-board'),
    };

    for (let index = 0; index < 3; index += 1) {
      await service.recommendFromMenuBoard({ id: USER_ID }, file);
    }

    // 공용 메뉴는 첫 요청에서만 읽고, 개인 메뉴(사용자 하나 분량)는 요청마다 읽는다.
    expect(catalogLoads.filter((scope) => scope === 'public')).toHaveLength(1);
    expect(catalogLoads.filter((scope) => scope === 'personal')).toHaveLength(
      3,
    );
    // 대체 경로에서 ChatService·provider가 메뉴 목록을 직접 SQL로 읽지 않는다(예전 `(식약처_음식)` 전체 읽기).
    expect(chatMenuRepository.createQueryBuilder).not.toHaveBeenCalled();
    // MenuEntity는 고른 메뉴만 읽는다.
    expect(getMenusByIds.mock.calls.map(([, menuIds]) => menuIds)).toEqual([
      [101, 103],
      [101, 103],
      [101, 103],
    ]);
    recommend.mock.calls.forEach(([{ candidateMenus }]) => {
      expect(candidateMenus.map((menu: any) => menu.id)).toEqual([101, 103]);
    });
  });

  it('벡터를 끈 경로도 같은 캐시를 쓰고 `(식약처_음식)` 메뉴(공용 + 내 개인)만 후보로 쓴다', async () => {
    process.env.VECTOR_SEARCH_ENABLED = 'false';
    const { service, catalogLoads } = createService();

    const first =
      await service.chatGenericMenuMatcher.matchGenericMenuCandidatesToDbMenusByVector(
        USER_ID,
        CANDIDATES,
        {},
      );
    const second =
      await service.chatGenericMenuMatcher.matchGenericMenuCandidatesToDbMenusByVector(
        USER_ID,
        CANDIDATES,
        {},
      );

    expect(first.map((menu: any) => menu.id)).toEqual([101, 103]);
    expect(second.map((menu: any) => menu.id)).toEqual([101, 103]);
    expect(catalogLoads.filter((scope) => scope === 'public')).toHaveLength(1);
    // 접두어 없는 공용(301)·내 개인(402) 메뉴와 남의 개인 메뉴(501)는 후보가 아니다.
    const candidateIds = (
      await service.chatGenericMenuMatcher.getDefaultScopedCatalogCandidateMenus(
        USER_ID,
      )
    ).map((menu: any) => menu.id);
    expect(candidateIds).toEqual([101, 102, 103]);
  });

  it('같은 메뉴로 매칭된 후보는 한 번만 읽고, 결과는 최대 개수까지만 돌려준다', async () => {
    process.env.GEMINI_GENERIC_MENU_MATCHED_MENU_LIMIT = '2';
    const { service, getMenusByIds } = createService();

    const menus =
      await service.chatGenericMenuMatcher.matchGenericMenuCandidatesToDbMenusLocally(
        USER_ID,
        [
          CANDIDATES[0],
          CANDIDATES[0],
          { name: '된장찌개', originalName: null, brand: null, category: null },
          CANDIDATES[1],
        ],
      );

    expect(getMenusByIds).toHaveBeenCalledTimes(1);
    expect(getMenusByIds).toHaveBeenCalledWith(USER_ID, [101, 102, 103]);
    expect(menus.map((menu: any) => menu.id)).toEqual([101, 102]);
  });

  it('캐시를 읽은 뒤 지워진 메뉴는 빠지고, 개수 제한은 남은 메뉴에 건다', async () => {
    process.env.GEMINI_GENERIC_MENU_MATCHED_MENU_LIMIT = '2';
    const { service, getMenusByIds } = createService();
    // 101이 캐시 TTL 안에 지워졌다고 친다(실제 getMenusByIds는 is_deleted=1을 뺀다).
    getMenusByIds.mockImplementation(async (_userId: number, ids: number[]) =>
      ids
        .filter((id) => id !== 101)
        .map((id) => ({
          ...MENU_ROWS.find((menu) => menu.id === id),
          is_deleted: 0,
        })),
    );

    const menus =
      await service.chatGenericMenuMatcher.matchGenericMenuCandidatesToDbMenusLocally(
        USER_ID,
        [
          CANDIDATES[0],
          { name: '된장찌개', originalName: null, brand: null, category: null },
          CANDIDATES[1],
        ],
      );

    expect(getMenusByIds).toHaveBeenCalledWith(USER_ID, [101, 102, 103]);
    expect(menus.map((menu: any) => menu.id)).toEqual([102, 103]);
  });
});
