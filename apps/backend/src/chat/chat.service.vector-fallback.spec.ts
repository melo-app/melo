import { ChatService } from './chat.service';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatImageUploader } from './chat-image-uploader';
import { ChatUserRecordReader } from './chat-user-record-reader';
import { ChatConversationMemory } from './chat-conversation-memory';
import { ChatMealRecorder } from './chat-meal-recorder';
import { ChatRecommendationCandidateFinder } from './chat-recommendation-candidate-finder';
import { ChatGenericMenuMatcher } from './chat-generic-menu-matcher';
import { ChatImageAnalyzer } from './chat-image-analyzer';
import { ChatManagementContextBuilder } from './chat-management-context-builder';
import { ChatRecommendationPresenter } from './chat-recommendation-presenter';
import { ChatMealFeedbackBuilder } from './chat-meal-feedback-builder';
import { HttpGeminiClient } from '../gemini/http-gemini.client';
import { FakeFileStorage } from '../storage/fake-file-storage';
import type {
  MenuVectorSearchOptions,
  MenuVectorSearchResult,
} from '../vector/menu-vector.service';
import {
  searchMenusByTextOrThrowVectorFailure,
  VectorSearchFailedError,
} from '../vector/vector-search-failure';

// #39: 메뉴판 추천(B)·피드백/자연어 식사 기록(C)에서 벡터 검색이 실패해도 요청이 실패하지 않고
// 벡터를 끈 경로(로컬 문자열 유사도)의 결과로 응답하는지 확인한다.

// 벡터 검색 Fake. results를 주면 그 결과를, error를 주면 그 오류를 던진다.
class FakeMenuVectorService {
  readonly calls: Array<{ query: string; options: MenuVectorSearchOptions }> =
    [];

  constructor(
    private readonly behavior:
      | { results: MenuVectorSearchResult[] }
      | { error: unknown },
  ) {}

  async searchMenusByText(
    query: string,
    options: MenuVectorSearchOptions,
  ): Promise<MenuVectorSearchResult[]> {
    this.calls.push({ query, options });

    if ('error' in this.behavior) {
      throw this.behavior.error;
    }

    return this.behavior.results;
  }
}

const menu = (id: number, name: string, brand: string | null = null) => ({
  id,
  name,
  brand,
  category: null,
  is_deleted: 0,
});

// 로컬 경로가 고를 메뉴 목록. 공용 메뉴 캐시(C)와 SQL 기본 범위 후보(B) 양쪽에 같은 목록을 쓴다.
const LOCAL_MENUS = [
  menu(101, '(식약처_음식) 김치찌개'),
  menu(102, '(식약처_음식) 된장찌개'),
  menu(103, '(식약처_음식) 비빔밥'),
];
const VECTOR_MENU = menu(201, '(식약처_음식) 돼지고기 김치찌개');
const ALL_MENUS = [...LOCAL_MENUS, VECTOR_MENU];

const CANDIDATES = [
  { name: '김치찌개', originalName: null, brand: null, category: null },
  { name: '비빔밥', originalName: null, brand: null, category: null },
];

const embeddingUnavailableError = () =>
  Object.assign(new Error('Gemini embedding pipeline is unavailable'), {
    status: 503,
  });

describe('ChatService vector search fallback (#39)', () => {
  const originalVectorSearchEnabled = process.env.VECTOR_SEARCH_ENABLED;

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalVectorSearchEnabled === undefined) {
      delete process.env.VECTOR_SEARCH_ENABLED;
    } else {
      process.env.VECTOR_SEARCH_ENABLED = originalVectorSearchEnabled;
    }
  });

  const createService = (menuVectorService?: FakeMenuVectorService): any => {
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
    const foodImageMenuCatalog = {
      getCandidateMenus: jest.fn().mockResolvedValue(LOCAL_MENUS),
    };
    // 추천 후보 조회(묶음 03)·일반 메뉴 후보 매칭(묶음 11) provider(#59). 벡터 Fake는 두 provider에 같은 것을 넣는다.
    const chatRecommendationCandidateFinder =
      new ChatRecommendationCandidateFinder(
        {} as never,
        menuVectorService as never,
      );
    const chatGenericMenuMatcher = new ChatGenericMenuMatcher(
      {} as never,
      chatGeminiCaller,
      chatConversationMemory,
      chatRecommendationCandidateFinder,
      foodImageMenuCatalog as never,
      menuVectorService as never,
    );
    // 추천 소개문·최종 선택 provider(#61). ChatService와 식단 피드백 provider(#67)가 같은 인스턴스를 쓴다.
    const chatRecommendationPresenter = new ChatRecommendationPresenter(
      chatGeminiCaller,
      chatRecommendationCandidateFinder,
    );
    const service = new ChatService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      chatGeminiCaller,
      chatUserRecordReader,
      new ChatImageUploader(new FakeFileStorage()),
      chatConversationMemory,
      chatRecommendationCandidateFinder,
      chatGenericMenuMatcher,
      foodImageMenuCatalog as never,
      // 이미지 흐름 단계 provider(#60). 메뉴판 후보 생성은 아래 stub이 가로챈다.
      new ChatImageAnalyzer(
        {} as never,
        {} as never,
        chatGeminiCaller,
        chatConversationMemory,
        chatGenericMenuMatcher,
        {} as never,
      ),
      // 개인화 관리·생리주기 문맥 단계 provider(#60). 생리 기록 저장소는 ChatService에서 옮겼다.
      new ChatManagementContextBuilder(
        {} as never,
        { find: jest.fn().mockResolvedValue([]) } as never,
        chatUserRecordReader,
      ),
      chatRecommendationPresenter,
      // 식단 피드백 흐름 provider(#67). 피드백 후보 계획·응답 조립은 아래 테스트가 이 필드를 가로챈다.
      new ChatMealFeedbackBuilder(
        {} as never,
        chatGeminiCaller,
        chatUserRecordReader,
        chatConversationMemory,
        chatGenericMenuMatcher,
        chatRecommendationPresenter,
      ),
    ) as any;

    // DB 접근만 막는다. 매칭 판단(문자열 유사도·결과 조합)은 실제 코드가 돈다.
    jest
      .spyOn(chatRecommendationCandidateFinder as any, 'getMenusByIds')
      .mockImplementation(async (_userId: number, menuIds: number[]) =>
        menuIds
          .map((menuId) => ALL_MENUS.find((item) => item.id === menuId))
          .filter(Boolean),
      );
    jest
      .spyOn(
        chatGenericMenuMatcher as any,
        'getDefaultScopedCatalogCandidateMenus',
      )
      .mockResolvedValue(LOCAL_MENUS);
    jest
      .spyOn(
        chatGenericMenuMatcher as any,
        'getSupportedGenericCandidateBrandKeys',
      )
      .mockResolvedValue(new Set());
    jest
      .spyOn(
        chatGenericMenuMatcher as any,
        'findGenericCandidateMenuByKeywordFallback',
      )
      .mockResolvedValue(null);
    jest
      .spyOn(
        chatGenericMenuMatcher as any,
        'rematchGenericCandidateMenuWithGemini',
      )
      .mockImplementation(async (_candidate: unknown, menus: any[]) => ({
        completed: true,
        menu: menus[0] ?? null,
      }));

    return service;
  };

  const createIntent = (service: any) => ({
    normalized_request: '김치찌개랑 비빔밥 먹었어',
    meal_time: null,
    desired_brand: null,
    desired_category: null,
    nutrition_focus: [],
    amount_preference: null,
    keywords: CANDIDATES.map((candidate) => candidate.name),
    include: service.emptyIntentConditionGroup(),
    exclude: service.emptyIntentConditionGroup(),
    nutrition_constraints: service.emptyNutritionConstraints(),
  });

  // 벡터를 끈 경로(VECTOR_SEARCH_ENABLED=false)의 결과. 오류 시 대체 결과와 비교하는 기준.
  const runWithVectorDisabled = async <T>(
    run: (service: any) => Promise<T>,
  ): Promise<T> => {
    process.env.VECTOR_SEARCH_ENABLED = 'false';
    const result = await run(createService());
    process.env.VECTOR_SEARCH_ENABLED = 'true';
    return result;
  };

  describe('메뉴판 추천(B) recommendFromMenuBoard', () => {
    const file = {
      size: 10,
      mimetype: 'image/jpeg',
      buffer: Buffer.from('menu-board'),
    };

    const stubMenuBoardFlow = (service: any): jest.SpyInstance<any, any[]> => {
      jest
        .spyOn(service.chatUserRecordReader, 'getRequiredUserInfo')
        .mockResolvedValue({ user: { id: 107 } });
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

    it('벡터 검색이 실패하면 요청을 실패시키지 않고 로컬 매칭 결과로 추천한다', async () => {
      process.env.VECTOR_SEARCH_ENABLED = 'true';
      const vector = new FakeMenuVectorService({
        error: embeddingUnavailableError(),
      });
      const service = createService(vector);
      const recommend = stubMenuBoardFlow(service);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

      const response = await service.recommendFromMenuBoard({ id: 107 }, file);

      const expectedMenus = await runWithVectorDisabled<any[]>((disabled) =>
        disabled.chatGenericMenuMatcher.matchGenericMenuCandidatesToDbMenusByVector(
          107,
          CANDIDATES,
          createIntent(disabled),
        ),
      );
      expect(vector.calls.length).toBeGreaterThan(0);
      expect(expectedMenus.map((item: any) => item.id)).toEqual([101, 103]);
      expect(recommend.mock.calls[0][0].candidateMenus).toEqual(expectedMenus);
      expect(response.recommendations).toEqual([
        { menu_id: 101 },
        { menu_id: 103 },
      ]);
      expect(warn).toHaveBeenCalledWith(
        '[CHAT] menu board vector match failed, fallback to local match',
        { message: 'Gemini embedding pipeline is unavailable' },
      );
    });

    it('벡터 검색이 성공하면 지금처럼 벡터 매칭 결과를 쓰고 로컬 매칭을 부르지 않는다', async () => {
      process.env.VECTOR_SEARCH_ENABLED = 'true';
      const vector = new FakeMenuVectorService({
        results: [{ menuId: VECTOR_MENU.id, distance: 0.1 }],
      });
      const service = createService(vector);
      const recommend = stubMenuBoardFlow(service);
      const localMatch = jest.spyOn(
        service.chatGenericMenuMatcher,
        'matchGenericMenuCandidatesToDbMenusLocally',
      );

      await service.recommendFromMenuBoard({ id: 107 }, file);

      expect(localMatch).not.toHaveBeenCalled();
      expect(
        recommend.mock.calls[0][0].candidateMenus.map((item: any) => item.id),
      ).toEqual([VECTOR_MENU.id]);
    });

    it('벡터 검색이 아닌 오류(MySQL 등)는 지금처럼 요청을 실패시킨다', async () => {
      process.env.VECTOR_SEARCH_ENABLED = 'true';
      const service = createService(
        new FakeMenuVectorService({
          results: [{ menuId: VECTOR_MENU.id, distance: 0.1 }],
        }),
      );
      stubMenuBoardFlow(service);
      const mysqlError = new Error('mysql connection lost');
      service.chatRecommendationCandidateFinder.getMenusByIds.mockRejectedValue(
        mysqlError,
      );
      const localMatch = jest.spyOn(
        service.chatGenericMenuMatcher,
        'matchGenericMenuCandidatesToDbMenusLocally',
      );

      await expect(
        service.recommendFromMenuBoard({ id: 107 }, file),
      ).rejects.toBe(mysqlError);
      expect(localMatch).not.toHaveBeenCalled();
    });
  });

  describe('피드백·자연어 식사 기록(C) matchGenericMenuCandidatesToFeedbackMenus', () => {
    it('벡터 검색이 실패하면 벡터를 끈 경로와 같은 결과를 돌려준다', async () => {
      process.env.VECTOR_SEARCH_ENABLED = 'true';
      const service = createService(
        new FakeMenuVectorService({ error: embeddingUnavailableError() }),
      );
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

      const result =
        await service.chatGenericMenuMatcher.matchGenericMenuCandidatesToFeedbackMenus(
          107,
          CANDIDATES,
          createIntent(service),
        );

      const expected = await runWithVectorDisabled((disabled) =>
        disabled.chatGenericMenuMatcher.matchGenericMenuCandidatesToFeedbackMenus(
          107,
          CANDIDATES,
          createIntent(disabled),
        ),
      );
      expect(result).toEqual(expected);
      expect(
        result.map(({ inputMenuName, menu: matched }: any) => [
          inputMenuName,
          matched.id,
        ]),
      ).toEqual([
        ['김치찌개', 101],
        ['비빔밥', 103],
      ]);
      expect(warn).toHaveBeenCalledWith(
        '[CHAT] feedback menu vector match failed, fallback to local match',
        { message: 'Gemini embedding pipeline is unavailable' },
      );
    });

    it('벡터 검색이 성공하면 지금처럼 벡터 매칭 결과를 쓴다', async () => {
      process.env.VECTOR_SEARCH_ENABLED = 'true';
      const service = createService(
        new FakeMenuVectorService({
          results: [{ menuId: VECTOR_MENU.id, distance: 0.1 }],
        }),
      );

      const result =
        await service.chatGenericMenuMatcher.matchGenericMenuCandidatesToFeedbackMenus(
          107,
          [CANDIDATES[0]],
          createIntent(service),
        );

      expect(result).toEqual([
        { inputMenuName: '김치찌개', menu: VECTOR_MENU },
      ]);
      expect(
        service.foodImageMenuCatalog.getCandidateMenus,
      ).not.toHaveBeenCalled();
    });

    it('요청 취소 오류는 대체 동작 없이 그대로 던진다', async () => {
      process.env.VECTOR_SEARCH_ENABLED = 'true';
      const abortError = Object.assign(new Error('aborted'), {
        name: 'AbortError',
      });
      const service = createService(
        new FakeMenuVectorService({ error: abortError }),
      );

      await expect(
        service.chatGenericMenuMatcher.matchGenericMenuCandidatesToFeedbackMenus(
          107,
          CANDIDATES,
          createIntent(service),
        ),
      ).rejects.toBe(abortError);
      expect(
        service.foodImageMenuCatalog.getCandidateMenus,
      ).not.toHaveBeenCalled();
    });

    it('자연어 식사 기록 parseMealRecordFromChatText가 벡터 오류에도 로컬 매칭 결과로 응답한다', async () => {
      process.env.VECTOR_SEARCH_ENABLED = 'true';
      const service = createService(
        new FakeMenuVectorService({ error: embeddingUnavailableError() }),
      );
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      // parseMealRecordFromChatText는 #59에서 ChatMealRecorder로 옮겼다(#50 결정 1). 위 createService의
      // 일반 메뉴 후보 매칭 provider(벡터 Fake·DB spy 포함)와 대화 기억 provider를 그대로 넣는다.
      // 이 테스트는 Gemini 파싱·정확 일치 조회를 spy로 막는다.
      const recorder = new ChatMealRecorder(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        service.chatGeminiCaller,
        service.chatConversationMemory,
        service.chatGenericMenuMatcher,
      ) as any;
      jest
        .spyOn(recorder, 'generateMealRecordParsePlanWithGemini')
        .mockResolvedValue({
          items: [
            { name: '김치찌개', brand: null, category: null, quantityG: 400 },
            { name: '비빔밥', brand: null, category: null, quantityG: 300 },
          ],
          time: 1,
          date: '2026-12-07',
        });
      jest
        .spyOn(recorder, 'findMealRecordMenusMentionedExactlyInText')
        .mockResolvedValue([]);
      recorder.chatHistoryRepository = { create: jest.fn((value) => value) };
      jest
        .spyOn(service.chatConversationMemory, 'saveNewChatHistory')
        .mockResolvedValue({ id: 321 });

      const response = await recorder.parseMealRecordFromChatText(
        { id: 107 },
        { text: '점심에 김치찌개랑 비빔밥 먹었어' },
      );

      expect(response).toEqual(
        expect.objectContaining({
          chat_id: 321,
          menu_ids: [101, 103],
          menu_names: ['김치찌개', '비빔밥'],
          menu_quantities: [400, 300],
        }),
      );
    });

    it('식단 피드백 feedback이 벡터 오류에도 로컬 매칭 결과로 응답한다', async () => {
      process.env.VECTOR_SEARCH_ENABLED = 'true';
      const service = createService(
        new FakeMenuVectorService({ error: embeddingUnavailableError() }),
      );
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      jest
        .spyOn(service, 'buildGenericMenuCandidateUserContext')
        .mockResolvedValue({});
      jest
        .spyOn(
          service.chatMealFeedbackBuilder,
          'generateFeedbackMenuCandidatePlanWithGemini',
        )
        .mockResolvedValue({
          introMessage: '피드백 소개',
          candidates: CANDIDATES,
        });
      const buildResponse = jest
        .spyOn(service.chatMealFeedbackBuilder, 'buildFeedbackChatResponse')
        .mockResolvedValue({ chat_id: 1 });

      const response = await service.feedback(
        { id: 107 },
        { user: { id: 107 } },
        '김치찌개랑 비빔밥 먹었어',
        { menu_names: [] },
        createIntent(service),
        { messages: [] },
      );

      expect(response).toEqual({ chat_id: 1 });
      const matchedMenus = buildResponse.mock.calls[0][0] as any;
      expect(JSON.stringify(matchedMenus)).toContain('"id":101');
      expect(JSON.stringify(matchedMenus)).toContain('"id":103');
    });
  });

  describe('searchMenusByTextOrThrowVectorFailure', () => {
    it('벡터 검색 오류를 원래 message 그대로 VectorSearchFailedError로 감싼다', async () => {
      const original = embeddingUnavailableError();

      const promise = searchMenusByTextOrThrowVectorFailure(
        new FakeMenuVectorService({ error: original }),
        '김치찌개',
        { userId: 1, limit: 8 },
      );

      await expect(promise).rejects.toBeInstanceOf(VectorSearchFailedError);
      await expect(promise).rejects.toMatchObject({
        message: original.message,
        originalError: original,
      });
    });

    it('성공 결과는 그대로 돌려준다', async () => {
      const results = [{ menuId: 1, distance: 0.2 }];

      await expect(
        searchMenusByTextOrThrowVectorFailure(
          new FakeMenuVectorService({ results }),
          '김치찌개',
          { userId: 1, limit: 8 },
        ),
      ).resolves.toBe(results);
    });
  });
});
