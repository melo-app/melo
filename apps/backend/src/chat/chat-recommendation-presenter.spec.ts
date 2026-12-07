import { ChatRecommendationPresenter } from './chat-recommendation-presenter';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatRecommendationCandidateFinder } from './chat-recommendation-candidate-finder';
import { FakeGeminiClient } from '../gemini/fake-gemini.client';
import { ParsedChatIntent, buildFallbackIntent } from './chat-intent.util';

// #61에서 ChatService에서 옮긴 묶음 05(추천 소개문·최종 선택)를 Fake Gemini로 검사한다.
// 옮기기 전에는 이 경로를 직접 검사하는 테스트가 없었다. 기대값은 옮긴 코드의 현재 동작이다.
function createPresenter() {
  const gemini = new FakeGeminiClient();
  const presenter = new ChatRecommendationPresenter(
    new ChatGeminiCaller(gemini),
    new ChatRecommendationCandidateFinder({} as never),
  ) as any;
  return { presenter, gemini };
}

const rankedMenu = (id: number, name: string, finalScore = 50) => ({
  menu: {
    id,
    name,
    brand: '테스트브랜드',
    category: '한식',
    calories: 500,
    carbs: 60,
    protein: 25,
    fat: 15,
    sugars: 5,
    unit: 0,
    weight: 300,
    unit_quantity: '1인분',
  },
  score: { finalScore },
});

const intentWith = (
  overrides: Partial<ParsedChatIntent> = {},
  menuNames: string[] = [],
): ParsedChatIntent => {
  const intent = buildFallbackIntent('메뉴 추천해줘');
  return {
    ...intent,
    ...overrides,
    include: { ...intent.include, menu_names: menuNames },
  };
};

const userInfo = { goal: 0, target_calories: 2000, target_ratio: [5, 3, 2] };
const dailyNutrition = { calories: 800, carbs: 100, protein: 40, fat: 20 };
const basis = {
  remainingCalories: 1200,
  remainingMacros: { carbs: 150, protein: 110, fat: 45 },
};

describe('ChatRecommendationPresenter', () => {
  let consoleError: jest.SpyInstance;
  // 재정렬 on/off와 후보 수는 호출할 때마다 env에서 읽는다. 셸·CI 값과 관계없이 기본값으로 검사한다.
  const rerankEnvKeys = [
    'GEMINI_MENU_RERANK_ENABLED',
    'GEMINI_MENU_RERANK_CANDIDATE_LIMIT',
  ];
  const originalEnv = Object.fromEntries(
    rerankEnvKeys.map((key) => [key, process.env[key]]),
  );

  beforeEach(() => {
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    rerankEnvKeys.forEach((key) => delete process.env[key]);
  });

  afterEach(() => {
    consoleError.mockRestore();
    rerankEnvKeys.forEach((key) => {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    });
  });

  describe('selectFinalRankedMenus', () => {
    const menus = Array.from({ length: 12 }, (_, index) =>
      rankedMenu(index + 1, `메뉴${index + 1}`, 100 - index),
    );
    const params = (introSource = 'text_recommendation') => ({
      input: '메뉴 추천해줘',
      intent: intentWith(),
      userInfo,
      basis,
      localRankedMenus: menus,
      introSource,
    });

    it('skips the Gemini rerank for image sources and returns the local top 10', async () => {
      const { presenter, gemini } = createPresenter();

      const result = await presenter.selectFinalRankedMenus(
        params('menu_board_recommendation'),
      );

      expect(result.map((item) => item.menu.id)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
      ]);
      expect(gemini.requests).toHaveLength(0);
    });

    it('puts the Gemini-selected ids first, drops unknown or duplicate ids, then fills by local rank', async () => {
      const { presenter, gemini } = createPresenter();
      gemini.respondJson({ selected_menu_ids: [12, 3, 999, 3] });

      const result = await presenter.selectFinalRankedMenus(params());

      expect(result.map((item) => item.menu.id)).toEqual([
        12, 3, 1, 2, 4, 5, 6, 7, 8, 9,
      ]);
      expect(gemini.requests).toHaveLength(1);
    });

    it('falls back to the local top 10 when Gemini fails', async () => {
      const { presenter, gemini } = createPresenter();
      gemini.failUnavailable();

      const result = await presenter.selectFinalRankedMenus(params());

      expect(result.map((item) => item.menu.id)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
      ]);
    });
  });

  describe('generateRecommendationPresentationWithGemini', () => {
    const params = (source = 'text_recommendation') => ({
      source,
      input: '메뉴 추천해줘',
      userInfo,
      dailyNutrition,
      basis,
      rankedMenus: [rankedMenu(1, '(식약처_음식) 김치찌개')],
      fallbackIntro: '대체 소개문',
      intent: intentWith(),
    });

    it('returns the Gemini intro cut to 300 characters', async () => {
      const { presenter, gemini } = createPresenter();
      gemini.respondJson({ intro_message: '가'.repeat(400) });

      const result =
        await presenter.generateRecommendationPresentationWithGemini(params());

      expect(result.intro_message).toBe('가'.repeat(300));
    });

    it('returns the fallback intro when Gemini fails', async () => {
      const { presenter, gemini } = createPresenter();
      gemini.failUnavailable();

      await expect(
        presenter.generateRecommendationPresentationWithGemini(params()),
      ).resolves.toEqual({ intro_message: '대체 소개문' });
    });

    it('sends the cleaned menu name and hides brands for image sources', async () => {
      const { presenter, gemini } = createPresenter();
      gemini.respondJson({ intro_message: '좋아' });

      await presenter.generateRecommendationPresentationWithGemini(
        params('menu_board_recommendation'),
      );

      const prompt = (
        gemini.requests[0].contents[0].parts[0] as { text: string }
      ).text;
      expect(prompt).toContain('"cleaned_menu":"김치찌개"');
      expect(prompt).not.toContain('테스트브랜드');
    });
  });

  describe('generateIntroMessageWithGemini', () => {
    it('returns the fallback when Gemini returns an empty intro', async () => {
      const { presenter, gemini } = createPresenter();
      gemini.respondJson({ intro_message: '   ' });

      await expect(
        presenter.generateIntroMessageWithGemini({
          source: 'text_feedback',
          input: '김치찌개 먹어도 돼?',
          userInfo,
          dailyNutrition,
          basis,
          fallback: '대체 문장',
        }),
      ).resolves.toBe('대체 문장');
    });
  });

  describe('alignRankedMenusWithIntro', () => {
    const menus = [
      rankedMenu(1, '제육볶음'),
      rankedMenu(2, '김밥'),
      rankedMenu(3, '샐러드'),
    ];

    it('moves the menu the intro recommends to the front', () => {
      const { presenter } = createPresenter();

      const result = presenter.alignRankedMenusWithIntro(
        menus,
        intentWith(),
        '**김밥** 먼저 가.\n\n가볍게 먹기 좋아.',
      );

      expect(result.hasMenuMention).toBe(true);
      expect(result.rankedMenus.map((item) => item.menu.id)).toEqual([2, 1, 3]);
    });

    it('keeps the order when the intro mentions no menu', () => {
      const { presenter } = createPresenter();

      const result = presenter.alignRankedMenusWithIntro(
        menus,
        intentWith(),
        '오늘은 가볍게 먹어.',
      );

      expect(result).toEqual({ rankedMenus: menus, hasMenuMention: false });
    });
  });

  describe('buildRecommendationIntroFallback', () => {
    it('uses the object particle for a high-protein request', () => {
      const { presenter } = createPresenter();

      expect(
        presenter.buildRecommendationIntroFallback({
          source: 'text_recommendation',
          input: '단백질 많은 거',
          intent: intentWith({ nutrition_focus: ['high_protein'] }),
          userInfo,
          rankedMenus: [rankedMenu(1, '닭가슴살 덮밥')],
        }),
      ).toBe(
        '**닭가슴살 덮밥을** 먼저 가.\n\n단백질을 챙기면서 섭취 흐름에도 부담이 덜해.',
      );
    });

    it('strips the public menu prefix for image sources', () => {
      const { presenter } = createPresenter();

      expect(
        presenter.buildRecommendationIntroFallback({
          source: 'menu_board_recommendation',
          input: '',
          intent: intentWith(),
          userInfo,
          rankedMenus: [rankedMenu(1, '(식약처_음식) 김치찌개')],
        }),
      ).toBe(
        '**김치찌개** 먼저 봐.\n\n사진 후보 중 사용자 목표와 섭취 흐름에 제일 무난해.',
      );
    });
  });
});
