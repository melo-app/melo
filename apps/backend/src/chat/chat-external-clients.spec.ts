import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatImageAnalyzer } from './chat-image-analyzer';
import { FakeGeminiClient } from '../gemini/fake-gemini.client';

// FileStorage 테스트("ChatService with FileStorage")는 chat-image-uploader.spec.ts로 옮겼다(#48).
// 식당 메뉴 추천 순위 테스트("ChatService restaurant menu rankings")는 chat-restaurant-menu-ranker.spec.ts로 옮겼다(#68).

// 메뉴판 rematch는 이미지 흐름 단계 provider로 옮겼다(#60).
function createImageAnalyzer() {
  const gemini = new FakeGeminiClient();
  const service = Object.create(ChatImageAnalyzer.prototype) as any;
  service.chatGeminiCaller = new ChatGeminiCaller(gemini);
  return { service, gemini };
}

describe('ChatService with GeminiClient', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  // callGeminiJson·callGeminiJsonWithImage 자체 동작은 chat-gemini-caller.spec.ts에서 검사한다(#42).
  describe('menu-board rematch fallback', () => {
    const recognition = { recognizedTexts: ['아메리카노'] };
    const candidates = [{ id: 1, name: '아메리카노' }];

    it('uses the Gemini selection when it succeeds', async () => {
      const { service, gemini } = createImageAnalyzer();
      gemini.respondJson({ candidate_menu_ids: [1, 99] });

      await expect(
        service.rematchMenuBoardCandidatesWithGemini(recognition, candidates),
      ).resolves.toEqual(candidates);
    });

    it('returns no menus when every Gemini model fails or times out', async () => {
      const { service, gemini } = createImageAnalyzer();
      gemini.failUnavailable();

      await expect(
        service.rematchMenuBoardCandidatesWithGemini(recognition, candidates),
      ).resolves.toEqual([]);
    });

    it('rethrows request cancellation instead of falling back', async () => {
      const { service, gemini } = createImageAnalyzer();
      const canceled = Object.assign(new Error('canceled'), {
        name: 'CanceledError',
      });
      gemini.failWith(canceled);

      await expect(
        service.rematchMenuBoardCandidatesWithGemini(recognition, candidates),
      ).rejects.toBe(canceled);
    });
  });
});
