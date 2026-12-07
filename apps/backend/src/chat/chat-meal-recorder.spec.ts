import { ChatMealRecorder } from './chat-meal-recorder';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatConversationMemory } from './chat-conversation-memory';
import { ChatRecommendationCandidateFinder } from './chat-recommendation-candidate-finder';
import { ChatGenericMenuMatcher } from './chat-generic-menu-matcher';
import { FakeGeminiClient } from '../gemini/fake-gemini.client';

// ChatMealRecorder(자연어 식사 기록·사용자 메뉴 검색, #50) 자체 동작. 아래 테스트 중 delete 1건을 뺀 나머지는
// chat.service.spec.ts에 있던 것을 입력·기대값 그대로 옮겼다. parseMealRecordFromChatText(조립 흐름)는 #59에서
// 이 provider로 옮겼고, 그 테스트도 chat.service.spec.ts에서 옮겼다. 벡터 오류 대체(#39) 테스트는
// chat.service.vector-fallback.spec.ts에 있다.
describe('ChatMealRecorder', () => {
  const createRecorder = (): any => {
    const chatGeminiCaller = new ChatGeminiCaller(new FakeGeminiClient());
    const chatConversationMemory = new ChatConversationMemory(
      {} as never,
      {} as never,
      {} as never,
      chatGeminiCaller,
      {} as never,
    );
    const chatRecommendationCandidateFinder =
      new ChatRecommendationCandidateFinder({} as never);

    return new ChatMealRecorder(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      chatGeminiCaller,
      chatConversationMemory,
      new ChatGenericMenuMatcher(
        {} as never,
        chatGeminiCaller,
        chatConversationMemory,
        chatRecommendationCandidateFinder,
        {} as never,
      ),
    );
  };

  // chat.service.spec.ts에서 옮긴 테스트(입력·기대값 그대로, #59). spy 대상만 이 provider로 바꿨다.
  it('returns and stores menu names aligned with parsed meal menu ids', async () => {
    const recorder = createRecorder();
    jest
      .spyOn(recorder.chatGeminiCaller, 'createChatTimingLogger')
      .mockReturnValue({
        mark: jest.fn(),
        end: jest.fn(),
      });
    jest
      .spyOn(recorder, 'generateMealRecordParsePlanWithGemini')
      .mockResolvedValue({
        items: [
          {
            name: '계란',
            brand: null,
            category: null,
            quantityG: 50,
          },
          {
            name: '현미밥',
            brand: null,
            category: null,
            quantityG: 180,
          },
        ],
        time: 1,
        date: '2026-09-29',
      });
    const menuSetLookup = jest
      .spyOn(recorder, 'findMealRecordMenuSetIdsMentionedInText')
      .mockResolvedValue([12]);
    jest
      .spyOn(recorder, 'findMealRecordMenusMentionedExactlyInText')
      .mockResolvedValue([]);
    jest
      .spyOn(
        recorder.chatGenericMenuMatcher,
        'matchGenericMenuCandidatesToFeedbackMenus',
      )
      .mockResolvedValue([
        {
          inputMenuName: '계란',
          menu: { id: 10, name: '(식약처_음식) 삶은 달걀' },
        },
        {
          inputMenuName: '현미밥',
          menu: { id: 20, name: '(식약처_음식) 현미밥' },
        },
      ]);
    recorder.chatHistoryRepository = {
      create: jest.fn((value) => value),
    };
    const saveHistory = jest
      .spyOn(recorder.chatConversationMemory, 'saveNewChatHistory')
      .mockResolvedValue({ id: 321 });

    const response = await recorder.parseMealRecordFromChatText(
      { id: 107 },
      { text: '점심으로 계란 1개와 현미밥 180g' },
    );

    expect(response).toEqual({
      chat_id: 321,
      menu_ids: [10, 20],
      menu_names: ['삶은 달걀', '현미밥'],
      menu_quantities: [50, 180],
      time: 1,
      date: '2026-09-29',
    });
    expect(response).not.toHaveProperty('menu_set_ids');
    expect(menuSetLookup).not.toHaveBeenCalled();
    expect(saveHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        response_payload: expect.objectContaining({
          meal_record_parse: expect.objectContaining({
            menu_ids: [10, 20],
            menu_names: ['삶은 달걀', '현미밥'],
            menu_quantities: [50, 180],
          }),
        }),
      }),
    );
    const savedHistory = saveHistory.mock.calls[0][0] as any;
    expect(savedHistory.response_payload.meal_record_parse).not.toHaveProperty(
      'menu_set_ids',
    );
  });

  it('retries meal-record parsing when a meal-mode food list is initially returned empty', async () => {
    const recorder = createRecorder();
    const callGeminiJson = jest
      .spyOn(recorder.chatGeminiCaller, 'callGeminiJson')
      .mockResolvedValueOnce({ items: [], time: null, date: null })
      .mockResolvedValueOnce({
        items: [
          {
            name: '소고기 샤브샤브',
            brand: null,
            category: '한식',
            quantity_g: 300,
          },
          {
            name: '아몬드크림치즈스틱',
            brand: null,
            category: '간식',
            quantity_g: 100,
          },
        ],
        time: null,
        date: null,
      });

    const result = await recorder.generateMealRecordParsePlanWithGemini(
      '저녁으로 소고기 샤브샤브, 간식으로 아몬드크림치즈스틱 2개',
    );

    expect(callGeminiJson).toHaveBeenCalledTimes(2);
    expect(callGeminiJson.mock.calls[0][0]).toContain(
      '식사 기록 모드를 켠 상태에서 보낸 입력',
    );
    expect(callGeminiJson.mock.calls[1][0]).toContain(
      '과거형 "먹었어"가 없다는 이유만으로 items를 비우지 마',
    );
    expect(result.items).toEqual([
      {
        name: '소고기 샤브샤브',
        brand: null,
        category: '한식',
        quantityG: 300,
      },
      {
        name: '아몬드크림치즈스틱',
        brand: null,
        category: '간식',
        quantityG: 100,
      },
    ]);
    expect(result.time).toBeNull();
  });

  it('normalizes a standalone egg meal record to boiled egg', () => {
    const recorder = createRecorder();

    expect(
      recorder.normalizeMealRecordParsedItem({
        name: '계란',
        quantity_g: 50,
      }),
    ).toEqual({
      name: '삶은 달걀',
      brand: null,
      category: null,
      quantityG: 50,
    });
    expect(
      recorder.normalizeMealRecordParsedItem({
        name: '계란빵',
        quantity_g: 80,
      }).name,
    ).toBe('계란빵');
    expect(
      recorder.normalizeMealRecordParsedItem({
        name: '계란 후라이',
        quantity_g: 60,
      }).name,
    ).toBe('계란 후라이');
  });

  it.each(['옥수수', '찐옥수수', '삶은 옥수수'])(
    'normalizes a generic corn meal record (%s) to steamed corn',
    (name) => {
      const recorder = createRecorder();

      expect(
        recorder.normalizeMealRecordParsedItem({
          name,
          quantity_g: 100,
        }).name,
      ).toBe('찐옥수수');
    },
  );

  it('does not normalize a specific corn dish to steamed corn', () => {
    const recorder = createRecorder();

    expect(
      recorder.normalizeMealRecordParsedItem({
        name: '옥수수찹쌀 도넛',
        quantity_g: 100,
      }).name,
    ).toBe('옥수수찹쌀 도넛');
  });

  it.each(['소금', '정제염', '식염', '소금장', '소금 양념장'])(
    'normalizes generic salt meal record (%s) to refined salt',
    (name) => {
      const recorder = createRecorder();

      expect(
        recorder.normalizeMealRecordParsedItem({
          name,
          quantity_g: 1,
        }).name,
      ).toBe('정제염');
    },
  );

  it.each(['맛소금', '죽염', '트러플소금'])(
    'does not normalize a specific salt (%s) to refined salt',
    (name) => {
      const recorder = createRecorder();

      expect(
        recorder.normalizeMealRecordParsedItem({
          name,
          quantity_g: 1,
        }).name,
      ).toBe(name);
    },
  );

  it('allows meal record metadata for image chat history', async () => {
    const recorder = createRecorder();
    const imageHistory = {
      id: 21,
      response_payload: { image_url: 'https://example.com/meal.jpg' },
      meal_record: null,
    };
    recorder.chatHistoryRepository = {
      findOne: jest.fn().mockResolvedValue(imageHistory),
      save: jest.fn(async (value) => value),
    };

    await recorder.recordMealFromChat(
      { id: 9 },
      {
        chat_id: 21,
        time: 2,
        menu_ids: [3],
        menu_quantities: [1],
        menu_input_modes: [0],
      },
    );

    expect(imageHistory.meal_record).toEqual({
      time: 2,
      menu_ids: [3],
      menu_quantities: [1],
      menu_input_modes: [0],
    });
  });

  it('allows meal record metadata for parsed text meal record chat', async () => {
    const recorder = createRecorder();
    const textMealRecordHistory = {
      id: 22,
      response_payload: { chat_category: 'meal_record_parse' },
      meal_record: null,
    };
    recorder.chatHistoryRepository = {
      findOne: jest.fn().mockResolvedValue(textMealRecordHistory),
      save: jest.fn(async (value) => value),
    };

    await recorder.recordMealFromChat(
      { id: 9 },
      {
        chat_id: 22,
        time: 1,
        menu_ids: [3],
        menu_quantities: [120],
        menu_input_modes: [1],
      },
    );

    expect(textMealRecordHistory.meal_record).toEqual({
      time: 1,
      menu_ids: [3],
      menu_quantities: [120],
      menu_input_modes: [1],
    });
  });

  it('rejects meal record metadata for ordinary text chat history', async () => {
    const recorder = createRecorder();
    recorder.chatHistoryRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 22,
        response_payload: { chat_category: 'general' },
        meal_record: null,
      }),
      save: jest.fn(),
    };

    await expect(
      recorder.recordMealFromChat(
        { id: 9 },
        {
          chat_id: 22,
          time: 2,
          menu_ids: [3],
          menu_quantities: [1],
          menu_input_modes: [0],
        },
      ),
    ).rejects.toThrow(
      'meal record mode is available only for image or meal record chat',
    );
  });

  // 새 테스트(#50): 식사 기록 삭제는 같은 사용자의 이미지·식사 기록 채팅에서 meal_record만 비우고 저장한다.
  it('clears meal record metadata on delete for the same user chat history', async () => {
    const recorder = createRecorder();
    const textMealRecordHistory = {
      id: 23,
      response_payload: { chat_category: 'meal_record_parse' },
      meal_record: {
        time: 1,
        menu_ids: [3],
        menu_quantities: [120],
        menu_input_modes: [1],
      },
    };
    const findOne = jest.fn().mockResolvedValue(textMealRecordHistory);
    const save = jest.fn(async (value) => value);
    recorder.chatHistoryRepository = { findOne, save };

    await recorder.deleteMealRecordFromChat({ id: 9 }, { chat_id: 23 });

    expect(findOne).toHaveBeenCalledWith({
      where: { id: 23, user: { id: 9 } },
    });
    expect(textMealRecordHistory.meal_record).toBeNull();
    expect(save).toHaveBeenCalledWith(textMealRecordHistory);
  });
});
