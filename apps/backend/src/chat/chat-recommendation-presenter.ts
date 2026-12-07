import { Injectable } from '@nestjs/common';
import { UserInfoEntity } from '../auth/entity/user/userInfo.entity';
import { MenuEntity } from '../home/entity/menu.entity';
import {
  roundNullableToOneDecimal,
  roundToOneDecimal,
} from '../utils/number.util';
import { ChatFeedbackResponseDto } from './dto/response-dto/chat-feedback-response-dto';
import { asNonEmptyString, escapeRegExp } from './chat-value.util';
import { normalizeCompactText } from './menu-text-similarity.util';
import { ParsedChatIntent } from './chat-intent.util';
import {
  DailyNutrition,
  RecommendationBasis,
  ScoreBreakdown,
  formatAmount,
  getEffectiveCarbs,
  getEffectiveFat,
  normalizeTargetRatio,
} from './chat-recommendation-score.util';
import {
  CHAT_RESPONSE_SYSTEM_INSTRUCTION,
  goalToLabel,
} from './chat-text-prompt.util';
import { ChatGeminiCaller, ChatTimingLogger } from './chat-gemini-caller';
import { ChatContextSummary } from './chat-conversation-memory';
import { ChatRecommendationCandidateFinder } from './chat-recommendation-candidate-finder';
import type { MenuRecognitionCandidate } from './chat-image-analyzer';

// 추천 소개문·최종 선택. 분리 지도(#23)의 "05 추천 소개문·최종 선택" 묶음(#61에서 ChatService에서 옮김).
// Gemini 재정렬로 최종 추천 메뉴 고르기(selectFinalRankedMenus), 추천·피드백 소개문 생성(generate*WithGemini)과
// 소개문이 실패했을 때의 대체 문장, 소개문이 언급한 메뉴를 맨 앞으로 옮기는 정렬(alignRankedMenusWithIntro)을 맡는다.
// 진입 흐름 01 recommendWithPreparedContext(ChatService에 남음)와 07 buildFeedbackChatResponse(#67부터 ChatMealFeedbackBuilder)가
// 이 provider를 필드로 부른다(#61 결정, #50 결정 1과 같은 방식). Gemini를 부르지 않는 소개문 대체·정렬 헬퍼도 순수 함수 파일로 떼지 않고 여기에 둔다(#61 결정 1).
// 프롬프트 문자열은 옮기기 전과 같다.

export type ChatIntroMessageSource =
  | 'text_recommendation'
  | 'text_feedback'
  | 'menu_board_recommendation'
  | 'food_image_feedback'
  | 'nutrition_label_feedback';

export type RankedMenu = {
  menu: MenuEntity;
  score: ScoreBreakdown;
};

@Injectable()
export class ChatRecommendationPresenter {
  constructor(
    private readonly chatGeminiCaller: ChatGeminiCaller,
    private readonly chatRecommendationCandidateFinder: ChatRecommendationCandidateFinder,
  ) {}

  buildRecommendationIntroFallback(params: {
    source: ChatIntroMessageSource;
    input: string;
    intent: ParsedChatIntent;
    userInfo: UserInfoEntity;
    rankedMenus: RankedMenu[];
  }): string {
    const topMenu = params.rankedMenus[0]?.menu;
    const topMenuName = topMenu
      ? this.toIntroDisplayMenuName(topMenu.name)
      : '첫 번째 메뉴';
    const topMenuWithObjectParticle =
      this.withKoreanObjectParticle(topMenuName);
    const isImageSource =
      params.source === 'menu_board_recommendation' ||
      params.source === 'food_image_feedback';

    if (isImageSource) {
      return `**${topMenuName}** 먼저 봐.\n\n사진 후보 중 사용자 목표와 섭취 흐름에 제일 무난해.`;
    }

    if (params.intent.include.menu_names.length >= 2) {
      return `비교하면 **${topMenuName}** 쪽이 더 나아.\n\n입력한 선택지 중 사용자 목표와 식사 흐름에 더 맞아.`;
    }

    if (params.intent.nutrition_focus.includes('high_protein')) {
      return `**${topMenuWithObjectParticle}** 먼저 가.\n\n단백질을 챙기면서 섭취 흐름에도 부담이 덜해.`;
    }

    if (params.intent.nutrition_focus.includes('light_meal')) {
      return `**${topMenuName}** 괜찮아.\n\n가볍게 먹기 좋고 남은 섭취량을 크게 흔들지 않아.`;
    }

    if (params.intent.nutrition_focus.includes('hearty_meal')) {
      return `**${topMenuName}**으로 가.\n\n한 끼로 든든하고 포만감 균형이 좋아.`;
    }

    if (params.intent.desired_category) {
      return `${params.intent.desired_category} 중에서는 **${topMenuWithObjectParticle}** 먼저 봐.\n\n사용자 목표 기준으로 제일 무난해.`;
    }

    return `**${topMenuWithObjectParticle}** 먼저 추천해.\n\n섭취 흐름과 목표 기준으로 무난해.`;
  }

  isComparisonIntent(intent: ParsedChatIntent): boolean {
    return intent.include.menu_names.length >= 2;
  }

  private toIntroDisplayMenuName(menuName: string): string {
    let normalized = menuName
      .replace(/^\s*\((?:식약처|식약청|공공데이터)[^)]*\)\s*/g, '')
      .replace(/^\s*\[[^\]]+\]\s*/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    const parentheticalMatches = Array.from(
      normalized.matchAll(/\(([^)]{2,20})\)/g),
    )
      .map((match) => match[1].trim())
      .filter((value) => value.length >= 2);

    normalized = normalized
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (parentheticalMatches.length > 0) {
      const bestParenthetical = parentheticalMatches.sort(
        (a, b) => a.length - b.length,
      )[0];
      const compactBase = normalizeCompactText(normalized);
      const compactParenthetical = normalizeCompactText(bestParenthetical);

      if (
        compactParenthetical &&
        !compactBase.includes(compactParenthetical) &&
        compactParenthetical.length <= 8
      ) {
        normalized = bestParenthetical;
      }
    }

    const cleanupPatterns: Array<[RegExp, string]> = [
      [/^(?:바로먹는|즉석|간편|간편식|냉동|냉장|가정간편식|HMR)\s+/i, ''],
      [/^(?:대왕|옛날|전통|정통|프리미엄|오리지널|리얼)\s+/i, ''],
      [/^(?:매운양념|매콤한|매운|순한|담백한|고소한)\s+/i, ''],
      [/^(?:온면)\s+/i, ''],
      [/\s+(?:라면|면)\s+라면$/i, ' 라면'],
    ];

    cleanupPatterns.forEach(([pattern, replacement]) => {
      normalized = normalized.replace(pattern, replacement).trim();
    });

    return normalized || menuName;
  }

  alignRankedMenusWithIntro(
    rankedMenus: RankedMenu[],
    intent: ParsedChatIntent,
    introMessage: string,
  ): { rankedMenus: RankedMenu[]; hasMenuMention: boolean } {
    if (rankedMenus.length <= 1 || !introMessage.trim()) {
      return { rankedMenus, hasMenuMention: false };
    }

    const normalizedIntro = normalizeCompactText(
      introMessage.replace(/[*_\[\]\n\r]/g, ' '),
    );
    const comparisonNames = intent.include.menu_names
      .map((name) => normalizeCompactText(name))
      .filter((name) => name.length >= 2);
    const scoredIndexes = rankedMenus
      .map((rankedMenu, index) => ({
        index,
        score: this.calculateIntroMenuMentionScore(
          normalizedIntro,
          rankedMenu.menu.name,
          comparisonNames,
        ),
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index);
    const hasMenuMention = scoredIndexes.length > 0;
    const bestIndex = scoredIndexes[0]?.index ?? 0;

    if (bestIndex <= 0) {
      return { rankedMenus, hasMenuMention };
    }

    return {
      rankedMenus: [
        rankedMenus[bestIndex],
        ...rankedMenus.filter((_, index) => index !== bestIndex),
      ],
      hasMenuMention,
    };
  }

  private calculateIntroMenuMentionScore(
    normalizedIntro: string,
    menuName: string,
    comparisonNames: string[],
  ): number {
    const normalizedMenuName = normalizeCompactText(menuName);
    const normalizedDisplayName = normalizeCompactText(
      menuName.replace(/^\([^)]*\)\s*/g, ''),
    );
    const normalizedIntroDisplayName = normalizeCompactText(
      this.toIntroDisplayMenuName(menuName),
    );
    const aliases = Array.from(
      new Set(
        [
          normalizedIntroDisplayName,
          normalizedDisplayName,
          normalizedMenuName,
          ...comparisonNames,
        ]
          .filter((alias) => alias.length >= 2)
          .filter(
            (alias) =>
              normalizedMenuName.includes(alias) ||
              normalizedDisplayName.includes(alias) ||
              normalizedIntroDisplayName.includes(alias),
          ),
      ),
    );

    return aliases.reduce((bestScore, alias) => {
      if (!normalizedIntro.includes(alias)) {
        return bestScore;
      }

      const decisionPattern = new RegExp(
        `${escapeRegExp(alias)}.{0,18}(더나아|나아|추천|먼저|쪽|으로가|괜찮아)`,
      );
      const strongDecisionPattern = new RegExp(
        `${escapeRegExp(alias)}.{0,8}(더나아|나아|추천|먼저|쪽|으로가)`,
      );
      let score = alias.length;

      if (decisionPattern.test(normalizedIntro)) {
        score += 50;
      }
      if (strongDecisionPattern.test(normalizedIntro)) {
        score += 30;
      }

      return Math.max(bestScore, score);
    }, 0);
  }

  private withKoreanObjectParticle(value: string): string {
    return `${value}${this.hasKoreanFinalConsonant(value) ? '을' : '를'}`;
  }

  private hasKoreanFinalConsonant(value: string): boolean {
    const chars = Array.from(value.trim()).reverse();
    const lastMeaningfulChar = chars.find((char) =>
      /[가-힣A-Za-z0-9]/.test(char),
    );

    if (!lastMeaningfulChar) {
      return false;
    }

    const code = lastMeaningfulChar.charCodeAt(0);
    const hangulStart = '가'.charCodeAt(0);
    const hangulEnd = '힣'.charCodeAt(0);

    if (code < hangulStart || code > hangulEnd) {
      return false;
    }

    return (code - hangulStart) % 28 !== 0;
  }

  async generateIntroMessageWithGemini(params: {
    source: ChatIntroMessageSource;
    input: string;
    userInfo: UserInfoEntity;
    dailyNutrition: DailyNutrition;
    basis: RecommendationBasis;
    fallback: string;
    intent?: ParsedChatIntent;
    rankedMenus?: RankedMenu[];
    recognizedCandidates?: MenuRecognitionCandidate[];
    feedback?: ChatFeedbackResponseDto;
    matchedMenus?: Array<{ inputMenuName: string; menu: MenuEntity }>;
    extractedItems?: unknown[];
    chatContext?: ChatContextSummary;
  }): Promise<string> {
    const sourceLabelMap: Record<ChatIntroMessageSource, string> = {
      text_recommendation: '사용자 텍스트 기반 메뉴 추천',
      text_feedback: '사용자 텍스트 기반 메뉴 피드백',
      menu_board_recommendation: '메뉴판 사진 기반 메뉴 추천',
      food_image_feedback: '음식 사진 기반 메뉴 피드백',
      nutrition_label_feedback: '영양성분표 사진 기반 피드백',
    };

    const isImageSource =
      params.source === 'menu_board_recommendation' ||
      params.source === 'food_image_feedback' ||
      params.source === 'nutrition_label_feedback';
    const rankedMenuPayload = params.rankedMenus?.map(
      ({ menu, score }, index) => ({
        rank: index + 1,
        menu_id: menu.id,
        menu: menu.name,
        brand: isImageSource ? null : menu.brand,
        category: menu.category,
        calories: roundNullableToOneDecimal(menu.calories) ?? 0,
        score: roundToOneDecimal(score.finalScore),
      }),
    );
    const matchedMenuPayload = params.matchedMenus?.map(
      ({ inputMenuName, menu }, index) => ({
        rank: index + 1,
        input_menu_name: inputMenuName,
        menu_id: menu.id,
        menu: menu.name,
        brand: isImageSource ? null : menu.brand,
        category: menu.category,
        calories: roundNullableToOneDecimal(menu.calories) ?? 0,
      }),
    );
    const promptPayloadReplacer = (key: string, value: unknown) =>
      isImageSource && key === 'brand' ? undefined : value;

    const prompt = `
사용자에게 채팅 응답의 첫 문장 intro_message를 한국어 JSON object로 작성해줘.
반드시 JSON만 반환하고 코드펜스는 쓰지 마.

작성 규칙:
- intro_message는 90~200자 정도의 자연스러운 한국어 답변
- system_instruction의 코치 페르소나, 반말 해체, 결론 우선 구조를 반드시 적용
- 범용 질문 답변과 같은 페르소나/말투로 작성해
- 존댓말, 해요체, 하십시오체 금지. "좋아요", "가능합니다", "추천해요", "드릴게요" 같은 표현은 쓰지 마
- 딱딱한 해라체/문어체 금지. "~다.", "~이다.", "~한다.", "~하라."로 끝내지 마
- 문장은 "~야.", "~있어.", "~해.", "~먹어.", "~가.", "~나아.", "~괜찮아." 같은 편한 반말로 끝내
- 핵심 결론을 먼저 말하고, 이어서 짧은 이유나 실행 팁을 자연문으로 덧붙여
- "[결론]", "[이유]", "[Action]" 같은 라벨 텍스트는 쓰지 마
- 한 문장으로 길게 쓰지 말고, 1~2개의 짧은 문단으로 줄바꿈을 넣어 작성
- JSON 문자열 안에 줄바꿈은 \\n으로 포함
- 사용자가 "먹어도 돼?", "괜찮아?"처럼 물으면 먼저 명확하게 답하고, 그 뒤 조건과 조절법을 설명
- "안녕하세요", "안녕하세요!", "반가워요" 같은 인사 문구로 시작하지 않기
- 딱딱한 템플릿처럼 쓰지 말고, 실제 코치가 말하듯 현실적인 톤으로 작성
- 메뉴명/목표/섭취 흐름/사진 인식 맥락 중 중요한 것을 자연스럽게 반영
- 사용자 목표, 오늘 실제 기록된 식사, 남은 섭취 여유 중 중요한 정보를 반영해 개인화해
- intro_message에는 특정 브랜드명/매장명을 직접 언급하지 마. 브랜드 조건이 있어도 "그 매장에서는", "해당 브랜드에서는"처럼 표현해
- 최근 대화 맥락의 추천/피드백 카드 메뉴는 사용자가 먹은 음식이 아니야. 실제 섭취는 사용자가 직접 먹었다고 말했거나 오늘 식사 기록에 있는 메뉴만 기준으로 해
- 사용자의 실제 현재 시각을 알 수 없으니 사용자가 직접 말하지 않은 시간대/날짜/남은 하루를 추정하거나 언급하지 마
- 단, 사용자가 입력에서 시간 관련 표현을 직접 언급한 경우 그 표현은 그대로 반영해도 돼
- 추천 메뉴나 피드백 메뉴명은 가장 중요한 상위 1개만 언급
- 나머지 분량은 사용자 목표와의 관계 또는 현실적인 조절 팁 중 핵심 1가지만 짧게 말하기
- target_meal_calories 같은 서비스 내부 계산 기준이나 "이번 끼니 목표 칼로리" 표현은 사용자에게 말하지 않기
- 칼로리, 탄수화물 g, 단백질 g, 지방 g, 나트륨 mg, 비율 % 같은 구체적인 영양 수치는 말하지 않기
- 영양 설명이 필요하면 정성적인 표현으로만 말하기
- 단품/조합/다음 끼니 조절 같은 실행 가능한 팁은 1개만 포함
- 과장, 의학적 단정, 확정적인 건강 효과 표현은 피하기
- 죄책감을 자극하지 말고, 지속 가능한 선택을 돕는 방향으로 작성
- 장황한 응원 문구나 반복 설명은 쓰지 않기
- 느낌표는 필요할 때만 최대 1개 사용
- 사용자 텍스트의 종류가 메뉴 피드백이어도 위 분량, 줄바꿈, 상위 1개 메뉴명 언급, 내부 계산 기준 미노출 규칙을 동일하게 적용
- 이미지 기반 답변에서 "보내주신 사진은 {브랜드}의 {메뉴}로 보이네요"처럼 브랜드를 추정하거나 단정하는 표현 금지

사용자 텍스트의 종류:
${sourceLabelMap[params.source]}

사용자 입력:
${params.input}

최근 대화 요약:
${JSON.stringify(params.chatContext ?? null, promptPayloadReplacer)}

사용자 정보:
${JSON.stringify(
  {
    goal: goalToLabel(params.userInfo.goal),
    target_calories: params.userInfo.target_calories,
    target_ratio: normalizeTargetRatio(params.userInfo.target_ratio),
    consumed_today: {
      calories: roundToOneDecimal(params.dailyNutrition.calories),
      carbs: roundToOneDecimal(params.dailyNutrition.carbs),
      protein: roundToOneDecimal(params.dailyNutrition.protein),
      fat: roundToOneDecimal(params.dailyNutrition.fat),
    },
    remaining_today: {
      calories: roundToOneDecimal(params.basis.remainingCalories),
      carbs: roundToOneDecimal(params.basis.remainingMacros.carbs),
      protein: roundToOneDecimal(params.basis.remainingMacros.protein),
      fat: roundToOneDecimal(params.basis.remainingMacros.fat),
    },
  },
  promptPayloadReplacer,
)}

정규화 의도:
${JSON.stringify(params.intent ?? null, promptPayloadReplacer)}

알고리즘 추천 메뉴 랭크:
${JSON.stringify(rankedMenuPayload ?? null, promptPayloadReplacer)}

사진/텍스트에서 추출한 후보 랭크:
${JSON.stringify(
  params.recognizedCandidates ?? params.extractedItems ?? null,
  promptPayloadReplacer,
)}

피드백 메뉴 랭크:
${JSON.stringify(matchedMenuPayload ?? null, promptPayloadReplacer)}

피드백 결과:
${JSON.stringify(params.feedback ?? null, promptPayloadReplacer)}

반환 shape:
{
  "intro_message": "string"
}
`.trim();

    try {
      const data = await this.chatGeminiCaller.callGeminiJson(prompt, {
        context: 'intro-message',
        systemInstruction: CHAT_RESPONSE_SYSTEM_INSTRUCTION,
      });
      const introMessage = asNonEmptyString(data?.intro_message);

      if (!introMessage) {
        return params.fallback;
      }

      return introMessage.slice(0, 300);
    } catch {
      return params.fallback;
    }
  }

  async generateRecommendationPresentationWithGemini(params: {
    source: ChatIntroMessageSource;
    input: string;
    userInfo: UserInfoEntity;
    dailyNutrition: DailyNutrition;
    basis: RecommendationBasis;
    rankedMenus: RankedMenu[];
    fallbackIntro: string;
    intent?: ParsedChatIntent;
    recognizedCandidates?: MenuRecognitionCandidate[];
    chatContext?: ChatContextSummary;
  }): Promise<{ intro_message: string }> {
    const sourceLabelMap: Record<ChatIntroMessageSource, string> = {
      text_recommendation: '사용자 텍스트 기반 메뉴 추천',
      text_feedback: '사용자 텍스트 기반 메뉴 피드백',
      menu_board_recommendation: '메뉴판 사진 기반 메뉴 추천',
      food_image_feedback: '음식 사진 기반 메뉴 피드백',
      nutrition_label_feedback: '영양성분표 사진 기반 피드백',
    };
    const isImageSource =
      params.source === 'menu_board_recommendation' ||
      params.source === 'food_image_feedback' ||
      params.source === 'nutrition_label_feedback';
    const promptPayloadReplacer = (key: string, value: unknown) =>
      isImageSource && key === 'brand' ? undefined : value;
    const menusPayload = params.rankedMenus.map(({ menu, score }, index) => ({
      rank: index + 1,
      menu_id: menu.id,
      menu: menu.name,
      cleaned_menu: this.toIntroDisplayMenuName(menu.name),
      brand: isImageSource ? null : menu.brand,
      category: menu.category,
      amount: formatAmount(menu),
      calories: roundNullableToOneDecimal(menu.calories) ?? 0,
      carbs: roundToOneDecimal(getEffectiveCarbs(menu)),
      protein: roundNullableToOneDecimal(menu.protein) ?? 0,
      fat: roundToOneDecimal(getEffectiveFat(menu)),
      sugars: roundNullableToOneDecimal(menu.sugars) ?? 0,
      score: roundToOneDecimal(score.finalScore),
    }));
    const prompt = `
추천 응답에 사용할 intro_message를 한국어 JSON object로 작성해줘.
반드시 JSON만 반환하고 코드펜스는 쓰지 마.

작성 규칙:
- 90~200자 정도의 자연스러운 한국어 답변
- system_instruction의 코치 페르소나, 반말 해체, 결론 우선 구조를 반드시 적용
- 범용 질문 답변과 같은 페르소나/말투로 작성해
- 존댓말, 해요체, 하십시오체 금지. "좋아요", "가능합니다", "추천해요", "드릴게요" 같은 표현은 쓰지 마
- 딱딱한 해라체/문어체 금지. "~다.", "~이다.", "~한다.", "~하라."로 끝내지 마
- 문장은 "~야.", "~있어.", "~해.", "~먹어.", "~가.", "~나아.", "~괜찮아." 같은 편한 반말로 끝내
- 핵심 결론을 먼저 말하고, 이어서 짧은 이유나 실행 팁을 자연문으로 덧붙여
- "[결론]", "[이유]", "[Action]" 같은 라벨 텍스트는 쓰지 마
- 한 문장으로 길게 쓰지 말고, 1~2개의 짧은 문단으로 줄바꿈을 넣어 작성
- JSON 문자열 안에 줄바꿈은 \\n으로 포함
- "안녕하세요", "반가워요" 같은 인사 문구로 시작하지 않기
- 추천 메뉴명은 가장 중요한 상위 1개만 언급
- 후보 메뉴의 menu는 DB 원본명이고, cleaned_menu는 DB prefix/괄호 정도만 제거한 참고 이름이야
- intro_message에서 메뉴명을 언급할 때는 menu와 cleaned_menu를 보고 네가 직접 사용자에게 자연스러운 대표 음식명으로 정제해 말해
- "(식약처_음식)", "(식약처_가공)" 같은 DB prefix, 브랜드/제품명처럼 긴 원본명, 광고 문구형 이름은 절대 그대로 말하지 마
- 원본명이 길거나 제품명/문장형이면 가장 가까운 일반 음식명으로 말해. 예: "두마리같은한마리치킨주세요 닭튀김"은 "치킨", "옛날중국집간짜장곱빼기"는 "짜장면"처럼 말해
- 나머지는 사용자 목표와의 관계 또는 현실적인 조절 팁 중 핵심 1가지만 짧게 말하기
- 사용자 목표, 오늘 실제 기록된 식사, 남은 섭취 여유 중 중요한 정보를 반영해 개인화해
- intro_message에는 특정 브랜드명/매장명을 직접 언급하지 마. 브랜드 조건이 있어도 "그 매장에서는", "해당 브랜드에서는"처럼 표현해
- 최근 대화 맥락의 추천/피드백 카드 메뉴는 사용자가 먹은 음식이 아니야. 실제 섭취는 사용자가 직접 먹었다고 말했거나 오늘 식사 기록에 있는 메뉴만 기준으로 해
- 사용자의 실제 현재 시각을 알 수 없으니 사용자가 직접 말하지 않은 시간대/날짜/남은 하루를 추정하거나 언급하지 마
- 단, 사용자가 입력에서 시간 관련 표현을 직접 언급한 경우 그 표현은 그대로 반영해도 돼
- target_meal_calories 같은 서비스 내부 계산 기준이나 "이번 끼니 목표 칼로리" 표현은 사용자에게 말하지 않기
- 칼로리, 탄수화물 g, 단백질 g, 지방 g, 나트륨 mg, 비율 % 같은 구체적인 영양 수치는 말하지 않기
- 영양 설명이 필요하면 정성적인 표현으로만 말하기
- 과장, 의학적 단정, 확정적인 건강 효과 표현은 피하기
- 죄책감을 자극하지 말고, 지속 가능한 선택을 돕는 방향으로 작성
- 느낌표는 필요할 때만 최대 1개 사용
- 사용자 텍스트의 종류가 이미지 기반이면 특정 브랜드명을 절대 언급하지 않기

사용자 텍스트의 종류:
${sourceLabelMap[params.source]}

사용자 입력:
${params.input}

최근 대화 요약:
${JSON.stringify(params.chatContext ?? null, promptPayloadReplacer)}

사용자 정보:
${JSON.stringify(
  {
    goal: goalToLabel(params.userInfo.goal),
    target_calories: params.userInfo.target_calories,
    target_ratio: normalizeTargetRatio(params.userInfo.target_ratio),
    consumed_today: {
      calories: roundToOneDecimal(params.dailyNutrition.calories),
      carbs: roundToOneDecimal(params.dailyNutrition.carbs),
      protein: roundToOneDecimal(params.dailyNutrition.protein),
      fat: roundToOneDecimal(params.dailyNutrition.fat),
    },
    remaining_today: {
      calories: roundToOneDecimal(params.basis.remainingCalories),
      carbs: roundToOneDecimal(params.basis.remainingMacros.carbs),
      protein: roundToOneDecimal(params.basis.remainingMacros.protein),
      fat: roundToOneDecimal(params.basis.remainingMacros.fat),
    },
  },
  promptPayloadReplacer,
)}

정규화 의도:
${JSON.stringify(params.intent ?? null, promptPayloadReplacer)}

사진/텍스트에서 추출한 후보 랭크:
${JSON.stringify(params.recognizedCandidates ?? null, promptPayloadReplacer)}

후보 메뉴:
${JSON.stringify(menusPayload, promptPayloadReplacer)}

반환 shape:
{
  "intro_message": "string"
}
`.trim();

    try {
      const data = await this.chatGeminiCaller.callGeminiJson(prompt, {
        context: 'recommendation-presentation',
        systemInstruction: CHAT_RESPONSE_SYSTEM_INSTRUCTION,
      });
      const introMessage =
        asNonEmptyString(data?.intro_message) ?? params.fallbackIntro;

      return {
        intro_message: introMessage.slice(0, 300),
      };
    } catch {
      return {
        intro_message: params.fallbackIntro,
      };
    }
  }

  async selectFinalRankedMenus(params: {
    input: string;
    intent: ParsedChatIntent;
    userInfo: UserInfoEntity;
    basis: RecommendationBasis;
    localRankedMenus: RankedMenu[];
    introSource: ChatIntroMessageSource;
    timing?: ChatTimingLogger;
  }): Promise<RankedMenu[]> {
    const localTopMenus = params.localRankedMenus.slice(0, 10);

    if (
      params.introSource !== 'text_recommendation' ||
      params.localRankedMenus.length <= 10 ||
      !this.chatRecommendationCandidateFinder.isGeminiMenuRerankEnabled()
    ) {
      params.timing?.mark('gemini_rerank_skipped');
      return localTopMenus;
    }

    const selectedMenuIds = await this.selectFinalMenuIdsWithGemini(params);
    params.timing?.mark('gemini_rerank_completed', {
      selectedCount: selectedMenuIds.length,
    });

    if (selectedMenuIds.length === 0) {
      return localTopMenus;
    }

    const rankedMenuMap = new Map(
      params.localRankedMenus.map((rankedMenu) => [
        rankedMenu.menu.id,
        rankedMenu,
      ]),
    );
    const finalMenus: RankedMenu[] = [];

    selectedMenuIds.forEach((menuId) => {
      const rankedMenu = rankedMenuMap.get(menuId);

      if (
        rankedMenu &&
        !finalMenus.some((selected) => selected.menu.id === menuId)
      ) {
        finalMenus.push(rankedMenu);
      }
    });

    params.localRankedMenus.forEach((rankedMenu) => {
      if (
        finalMenus.length < 10 &&
        !finalMenus.some((selected) => selected.menu.id === rankedMenu.menu.id)
      ) {
        finalMenus.push(rankedMenu);
      }
    });

    return finalMenus.slice(0, 10);
  }

  private async selectFinalMenuIdsWithGemini(params: {
    input: string;
    intent: ParsedChatIntent;
    userInfo: UserInfoEntity;
    basis: RecommendationBasis;
    localRankedMenus: RankedMenu[];
  }): Promise<number[]> {
    const candidateLimit =
      this.chatRecommendationCandidateFinder.getGeminiRerankCandidateLimit();
    const candidates = params.localRankedMenus
      .slice(0, candidateLimit)
      .map(({ menu, score }, index) => ({
        local_rank: index + 1,
        menu_id: menu.id,
        menu: menu.name,
        brand: menu.brand,
        category: menu.category,
        calories: roundNullableToOneDecimal(menu.calories) ?? 0,
        protein: roundNullableToOneDecimal(menu.protein) ?? 0,
        internal_score: roundToOneDecimal(score.finalScore),
      }));
    const prompt = `
아래 후보 메뉴 중 사용자 문맥에 가장 잘 맞는 최종 추천 메뉴를 골라 한국어 JSON object로 반환해줘.
반드시 JSON만 반환하고 코드펜스는 쓰지 마.

선택 규칙:
- candidate_menus 안에 있는 menu_id만 사용
- 최종 추천은 최대 10개
- internal_score는 칼로리, 탄단지, 목표, 포만감, 당류, 의도 매칭을 종합한 내부 점수야
- 세부 점수는 생략되어 있으니 internal_score를 중요한 기준으로 참고해
- 사용자의 표현, 장소, 가볍게/든든하게 같은 문맥을 함께 고려해 순서를 조정해
- 내부 점수가 현저히 낮은 메뉴를 특별한 이유 없이 상위로 올리지 마
- 사용자가 특정 브랜드/카테고리를 말했으면 그 문맥을 우선해
- 다양성을 위해 거의 같은 메뉴가 여러 개면 더 적합한 것만 상위에 둬
- 설명 문장은 작성하지 말고 menu_id 배열만 반환

사용자 입력:
${params.input}

정규화 의도:
${JSON.stringify(params.intent)}

사용자 정보:
${JSON.stringify({
  goal: goalToLabel(params.userInfo.goal),
  target_calories: params.userInfo.target_calories,
  target_ratio: normalizeTargetRatio(params.userInfo.target_ratio),
})}

추천 기준:
${JSON.stringify({
  remaining_calories: roundToOneDecimal(params.basis.remainingCalories),
  remaining_macros: {
    carbs: roundToOneDecimal(params.basis.remainingMacros.carbs),
    protein: roundToOneDecimal(params.basis.remainingMacros.protein),
    fat: roundToOneDecimal(params.basis.remainingMacros.fat),
  },
})}

candidate_menus:
${JSON.stringify(candidates)}

반환 shape:
{
  "selected_menu_ids": [1, 2, 3]
}
`.trim();

    try {
      const data = await this.chatGeminiCaller.callGeminiJson(prompt);
      const selectedMenuIds = Array.isArray(data?.selected_menu_ids)
        ? data.selected_menu_ids
            .map((menuId) => Number(menuId))
            .filter((menuId) => Number.isFinite(menuId))
        : [];
      const candidateMenuIdSet = new Set(
        candidates.map((candidate) => candidate.menu_id),
      );

      return selectedMenuIds
        .filter((menuId) => candidateMenuIdSet.has(menuId))
        .slice(0, 10);
    } catch {
      return [];
    }
  }
}
