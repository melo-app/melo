import { asNonEmptyString, mergeTextValues } from './chat-value.util';
import { normalizeCompactText } from './menu-text-similarity.util';

// 채팅 의도 분석 중 Gemini를 부르지 않는 판정 순수 함수.
// 분리 지도(#23)의 "15 의도 분석·문맥" 묶음 중 순수 부분(#41에서 옮김).
// Gemini 호출(analyzeChatWithGemini)과 서버 시각 기반 끼니 추정(inferMealTimeFromClock,
// 타임존 코드)은 ChatService에 남아 있다.

export type ChatCategory =
  | 'feedback'
  | 'recommendation'
  | 'general'
  | 'inquiry';

export type ChatClassification = {
  chat_category: ChatCategory;
  menu_names: string[];
  context_dependent: boolean;
  context_action:
    | 'exclude_previous_recommendations'
    | 'reuse_previous_conditions'
    | 'evaluate_previous_menus'
    | null;
};

export type ParsedChatIntent = {
  normalized_request: string;
  meal_time: number | null;
  desired_brand: string | null;
  desired_category: string | null;
  nutrition_focus: string[];
  amount_preference: 'light' | 'regular' | 'hearty' | null;
  keywords: string[];
  include: IntentConditionGroup;
  exclude: IntentConditionGroup;
  nutrition_constraints: NutritionConstraints;
};

export type IntentConditionGroup = {
  brands: string[];
  categories: string[];
  menu_names: string[];
  keywords: string[];
};

export type NutritionConstraints = {
  max_calories: number | null;
  min_calories: number | null;
  min_protein: number | null;
  max_carbs: number | null;
  max_sugars: number | null;
  max_fat: number | null;
  max_sodium: number | null;
  caffeine_allowed: boolean | null;
};

// 의도 판정이 읽는 직전 대화 문맥. ChatContextSummary(chat-conversation-memory)가 이 타입을 포함(&)하므로
// 이 필드들의 정의는 여기 한 곳이다.
export type ChatIntentContext = {
  previous_user_input: string | null;
  previous_recommended_menu_names: string[];
  previous_feedback_menu_names: string[];
  previous_brand: string | null;
  previous_category_name: string | null;
  previous_meal_time: number | null;
};

export const normalizeContextAction = (
  value: unknown,
): ChatClassification['context_action'] => {
  return value === 'exclude_previous_recommendations' ||
    value === 'reuse_previous_conditions' ||
    value === 'evaluate_previous_menus'
    ? value
    : null;
};

export const shouldForceGeneralWithoutMenuCards = (
  input: string,
  classification: ChatClassification,
  chatContext: ChatIntentContext,
): boolean => {
  if (isExerciseOnlyGeneralQuestion(input)) {
    return true;
  }

  if (classification.chat_category === 'general') {
    return false;
  }

  if (
    (isContextualNutritionQuestion(input) || isContextualFoodFollowUp(input)) &&
    hasPreviousFoodContext(chatContext)
  ) {
    return false;
  }

  return !hasFoodOrMealCardSignal(input);
};

export const hasFoodOrMealCardSignal = (input: string): boolean => {
  const normalized = input.replace(/\s+/g, '').toLowerCase();

  return (
    /(먹|마시|마셔|식사|끼니|메뉴|음식|요리|배달|식당|맛집|카페|아침|점심|저녁|간식|야식|칼로리|열량|kcal|영양성분|탄수화물|탄수|당류|나트륨|지방|당알코올|대체당|식단|보충제)/.test(
      normalized,
    ) ||
    /(밥|국|탕|찌개|면|라면|국수|김밥|볶음밥|덮밥|비빔밥|죽|빵|버거|햄버거|피자|치킨|닭|고기|삼겹살|소고기|돼지|샤브샤브|샐러드|계란|달걀|두부|과일|귤|사과|수박|참외|포도|우유|음료|콜라|커피|라떼|케이크|과자|만두|떡볶이|김치|참치|소스|케첩|컵누들|프로틴|단백질쉐이크|단백질음료|더단백)/.test(
      normalized,
    )
  );
};

export const isExerciseOnlyGeneralQuestion = (input: string): boolean => {
  const normalized = input.replace(/\s+/g, '').toLowerCase();
  const hasWorkoutSignal =
    /(운동|근력|유산소|웨이트|헬스|근육|근손실|근성장|스트렝스|스쿼트|벤치프레스|데드리프트|오버헤드프레스|사레레|런닝|러닝|달리기|걷기|조깅|스트레칭|휴식|회복|어깨운동|가슴운동|등운동|하체운동|상체운동|복근운동)/.test(
      normalized,
    );
  const hasWorkoutContextTerm =
    /(세트|반복|횟수|중량|무게|강도|루틴)/.test(normalized) &&
    /(운동|웨이트|헬스|근력|근육|근성장|근손실)/.test(normalized);

  return (
    (hasWorkoutSignal || hasWorkoutContextTerm) &&
    !hasFoodOrMealCardSignal(input)
  );
};

export const isContextDependentInput = (input: string): boolean => {
  const normalized = input.replace(/\s+/g, '');
  return /(그거|그것|이거|이것|저거|저것|아까|방금|전에|이전|다른거|다른것|다른메뉴|비슷한|말고|빼고|제외)/.test(
    normalized,
  );
};

export const isContextualNutritionQuestion = (input: string): boolean => {
  const normalized = input.replace(/\s+/g, '');
  return /(칼로리|열량|단백질|탄수화물|탄수|지방|당류|나트륨|영양성분|몇kcal|몇칼로리|얼마나|몇이야|얼마야)/.test(
    normalized,
  );
};

export const isContextualFoodFollowUp = (input: string): boolean => {
  const normalized = input.replace(/\s+/g, '');
  const explicitFoodAction =
    /(먹어도돼|먹어도될까|먹어도괜찮|마셔도돼|마셔도될까|마셔도괜찮|먹었어|먹었다|먹음|마셨어|마셨다|식사했|기록해|먹어|마셔)/.test(
      normalized,
    );
  const hasFoodContextWord =
    /(식사|끼니|밥|반찬|국물|메뉴|음식|요리|칼로리|열량|영양성분|탄수|단백질|지방|당류|나트륨|포만감|간식|야식|아침|점심|저녁)/.test(
      normalized,
    );
  const hasContextPointer =
    /(그거|그것|이거|이것|저거|저것|거기에|여기에|같이|함께|곁들|아까|방금|전에|이전|위에|앞에|반찬없이|밥이랑만|밥이랑|밥만|밥추가|국물이랑)/.test(
      normalized,
    );
  const hasDecisionPhrase = /(괜찮아|어때|될까|나아|좋아)/.test(normalized);

  return (
    explicitFoodAction ||
    (hasFoodContextWord && hasContextPointer) ||
    (hasContextPointer && hasDecisionPhrase)
  );
};

export const hasPreviousFoodContext = (
  chatContext: ChatIntentContext,
): boolean => {
  return getContextMenuNames(chatContext).length > 0;
};

export const getContextMenuNames = (
  chatContext: ChatIntentContext,
): string[] => {
  return mergeTextValues(
    chatContext.previous_feedback_menu_names,
    chatContext.previous_recommended_menu_names,
    extractMenuNamesFromPreviousUserInput(chatContext.previous_user_input),
  ).slice(0, 5);
};

export const extractMenuNamesFromPreviousUserInput = (
  input: string | null,
): string[] => {
  if (!input) {
    return [];
  }

  const normalized = input
    .replace(
      /(?:오늘|어제|방금|아까|지금|이번에|나는|나|내가|저는|제가|먹었어|먹었는데|먹음|먹었다|먹었어요|먹은|먹고|먹어도|돼|괜찮아|어때|칼로리|열량|단백질|탄수화물|지방|몇이야|얼마야|알려줘)/g,
      ' ',
    )
    .replace(/[^\w가-힣\s,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) {
    return [];
  }

  return normalized
    .split(/\s*(?:랑|하고|과|와|,)\s*|\s+/)
    .map((value) => value.trim())
    .filter((value) => value.length >= 2 && !isContextPointerText(value))
    .slice(0, 5);
};

export const inferContextAction = (
  input: string,
  chatCategory: ChatCategory,
  contextDependent: boolean,
): ChatClassification['context_action'] => {
  if (!contextDependent) {
    return null;
  }

  const normalized = input.replace(/\s+/g, '');

  if (/(말고|빼고|제외|다른거|다른것|다른메뉴)/.test(normalized)) {
    return 'exclude_previous_recommendations';
  }

  if (
    chatCategory === 'feedback' &&
    /(먹어도돼|괜찮|어때|피드백|평가|판단)/.test(normalized)
  ) {
    return 'evaluate_previous_menus';
  }

  if (/(비슷한|그조건|그대로|아까처럼|전에처럼)/.test(normalized)) {
    return 'reuse_previous_conditions';
  }

  return null;
};

export const applyChatContextToIntent = (
  intent: ParsedChatIntent,
  chatContext: ChatIntentContext,
  classification: ChatClassification,
): ParsedChatIntent => {
  const nextIntent: ParsedChatIntent = {
    ...intent,
    include: {
      brands: [...intent.include.brands],
      categories: [...intent.include.categories],
      menu_names: [...intent.include.menu_names],
      keywords: [...intent.include.keywords],
    },
    exclude: {
      brands: [...intent.exclude.brands],
      categories: [...intent.exclude.categories],
      menu_names: [...intent.exclude.menu_names],
      keywords: [...intent.exclude.keywords],
    },
    keywords: [...intent.keywords],
    nutrition_focus: [...intent.nutrition_focus],
  };

  if (!classification.context_dependent) {
    return nextIntent;
  }

  if (classification.context_action === 'exclude_previous_recommendations') {
    nextIntent.exclude.menu_names = mergeTextValues(
      nextIntent.exclude.menu_names,
      chatContext.previous_recommended_menu_names,
      chatContext.previous_feedback_menu_names,
    );
  }

  if (classification.context_action === 'reuse_previous_conditions') {
    if (!nextIntent.desired_brand && chatContext.previous_brand) {
      nextIntent.desired_brand = chatContext.previous_brand;
    }
    if (!nextIntent.desired_category && chatContext.previous_category_name) {
      nextIntent.desired_category = chatContext.previous_category_name;
    }
    if (
      nextIntent.meal_time === null &&
      chatContext.previous_meal_time !== null
    ) {
      nextIntent.meal_time = chatContext.previous_meal_time;
    }
  }

  return nextIntent;
};

export const applyChatContextToClassification = (
  classification: ChatClassification,
  chatContext: ChatIntentContext,
): ChatClassification => {
  if (
    classification.chat_category !== 'feedback' ||
    classification.context_action !== 'evaluate_previous_menus'
  ) {
    return classification;
  }

  const contextMenuNames = mergeTextValues(
    chatContext.previous_feedback_menu_names,
    chatContext.previous_recommended_menu_names,
    extractMenuNamesFromPreviousUserInput(chatContext.previous_user_input),
  ).slice(0, 5);

  if (contextMenuNames.length === 0) {
    return classification;
  }

  const menuNames = classification.menu_names.filter(
    (menuName) => !isContextPointerText(menuName),
  );

  return {
    ...classification,
    menu_names: mergeTextValues(contextMenuNames, menuNames).slice(0, 5),
  };
};

export const isContextPointerText = (value: string): boolean => {
  const normalized = value.replace(/\s+/g, '');
  return /^(그거|그것|이거|이것|저거|저것|아까|방금|전에|이전|아까거|방금거|이전거)$/.test(
    normalized,
  );
};

export const normalizeMultiBrandSelectionIntent = (
  intent: ParsedChatIntent,
): ParsedChatIntent => {
  if (!intent.desired_brand || intent.include.brands.length < 2) {
    return intent;
  }

  const desiredBrandKey = normalizeCompactText(intent.desired_brand);
  const includeBrandKeys = intent.include.brands.map((brand) =>
    normalizeCompactText(brand),
  );

  if (!includeBrandKeys.includes(desiredBrandKey)) {
    return intent;
  }

  return {
    ...intent,
    desired_brand: null,
    include: {
      ...intent.include,
      brands: mergeTextValues(intent.include.brands, [intent.desired_brand]),
    },
  };
};

export const extractFeedbackMenuNamesFallback = (
  input: string,
  chatContext?: ChatIntentContext,
): string[] => {
  const normalized = input
    .replace(/먹어도\s*돼|괜찮아|어때|피드백|평가|판단|먹었는데/g, ' ')
    .replace(/[^\w가-힣\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) {
    if (chatContext && isContextDependentInput(input)) {
      return [
        ...chatContext.previous_feedback_menu_names,
        ...chatContext.previous_recommended_menu_names,
      ].slice(0, 5);
    }
    return [];
  }

  return normalized
    .split(/\s*(?:랑|하고|과|와|,)\s*/)
    .map((value) => value.trim())
    .filter((value) => value.length >= 2)
    .slice(0, 5);
};

export const buildFallbackIntent = (input: string): ParsedChatIntent => {
  const normalizedInput = input.trim();
  const meal_time = normalizedInput.includes('아침')
    ? 0
    : normalizedInput.includes('점심')
      ? 1
      : normalizedInput.includes('저녁')
        ? 2
        : normalizedInput.includes('간식')
          ? 3
          : normalizedInput.includes('야식')
            ? 4
            : null;

  const include = extractFallbackIncludeConditions(normalizedInput);
  const exclude = extractFallbackExcludeConditions(normalizedInput);

  return {
    normalized_request: normalizedInput,
    meal_time,
    desired_brand: extractBrandKeyword(normalizedInput),
    desired_category: extractCategoryKeyword(normalizedInput),
    nutrition_focus: [],
    amount_preference: null,
    keywords: [],
    include,
    exclude,
    nutrition_constraints: emptyNutritionConstraints(),
  };
};

export const extractFallbackIncludeConditions = (
  input: string,
): IntentConditionGroup => {
  const include = emptyIntentConditionGroup();
  const includedTerms = Array.from(
    input.matchAll(/([가-힣A-Za-z0-9]+)\s*(?:만|중에서|위주|로)/g),
  )
    .map((match) => match[1]?.trim())
    .filter((term): term is string => !!term && term.length >= 2);

  includedTerms.forEach((term) => {
    const brand = extractBrandKeyword(term);
    const category = extractCategoryKeyword(term);

    if (brand) {
      include.brands.push(brand);
      return;
    }

    if (category) {
      include.categories.push(category);
      return;
    }

    include.keywords.push(term);
  });

  return include;
};

export const extractFallbackExcludeConditions = (
  input: string,
): IntentConditionGroup => {
  const exclude = emptyIntentConditionGroup();
  const excludedTerms = Array.from(
    input.matchAll(/([가-힣A-Za-z0-9]+)\s*(?:제외|빼고|말고)/g),
  )
    .map((match) => match[1]?.trim())
    .filter((term): term is string => !!term && term.length >= 2);

  excludedTerms.forEach((term) => {
    const brand = extractBrandKeyword(term);
    const category = extractCategoryKeyword(term);

    if (brand) {
      exclude.brands.push(brand);
      return;
    }

    if (category) {
      exclude.categories.push(category);
      return;
    }

    exclude.menu_names.push(term);
  });

  if (
    input.includes('카페인') &&
    (input.includes('제외') ||
      input.includes('빼고') ||
      input.includes('없는') ||
      input.includes('디카페인'))
  ) {
    exclude.keywords.push('카페인');
  }

  return exclude;
};

// 텍스트에서 브랜드를 뽑지 않는다(항상 null). 브랜드는 Gemini 분석 결과만 쓴다.
// 이동 전 시그니처를 그대로 두려고 쓰지 않는 인자를 남겼다.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const extractBrandKeyword = (input: string): string | null => {
  return null;
};

export const extractCategoryKeyword = (input: string): string | null => {
  return normalizeCategoryKeyword(input);
};

export const normalizeCategoryKeyword = (
  input: string | null,
): string | null => {
  if (!input) {
    return null;
  }

  const compact = input.replace(/\s+/g, '').toLowerCase();
  const categoryAliases: Array<{ category: string; aliases: string[] }> = [
    { category: '버거', aliases: ['햄버거', '버거', '버거류', '버거종류'] },
    { category: '샌드위치', aliases: ['샌드위치', '샌드위치류'] },
    { category: '도시락', aliases: ['도시락', '도시락류'] },
    { category: '샐러드', aliases: ['샐러드', '샐러드류'] },
    { category: '치킨', aliases: ['치킨', '치킨류'] },
    { category: '라면', aliases: ['라면', '라멘', '면류'] },
  ];

  return (
    categoryAliases.find(({ aliases }) =>
      aliases.some((alias) => compact.includes(alias)),
    )?.category ?? null
  );
};

export const emptyIntentConditionGroup = (): IntentConditionGroup => {
  return {
    brands: [],
    categories: [],
    menu_names: [],
    keywords: [],
  };
};

export const emptyNutritionConstraints = (): NutritionConstraints => {
  return {
    max_calories: null,
    min_calories: null,
    min_protein: null,
    max_carbs: null,
    max_sugars: null,
    max_fat: null,
    max_sodium: null,
    caffeine_allowed: null,
  };
};

export const normalizeLightweightIntentConditionGroup = (
  value: unknown,
  fallback: IntentConditionGroup,
): IntentConditionGroup => {
  if (!value || typeof value !== 'object') {
    return {
      brands: fallback.brands,
      categories: fallback.categories,
      menu_names: fallback.menu_names,
      keywords: [],
    };
  }

  const source = value as Partial<Record<keyof IntentConditionGroup, unknown>>;
  const brands = normalizeFreeTextArray(source.brands, fallback.brands);
  const categories = Array.from(
    new Set(
      normalizeFreeTextArray(source.categories, fallback.categories)
        .map((category) => normalizeCategoryKeyword(category) ?? category)
        .filter((category) => category.length >= 2),
    ),
  );
  const menuNames = normalizeFreeTextArray(
    source.menu_names,
    fallback.menu_names,
  );

  return {
    brands,
    categories,
    menu_names: menuNames,
    keywords: [],
  };
};

export const normalizeFreeTextArray = (
  value: unknown,
  fallback: string[],
): string[] => {
  if (!Array.isArray(value)) {
    return fallback;
  }

  const normalized = value
    .map((item) => asNonEmptyString(item))
    .filter((item): item is string => !!item && item.length >= 2)
    .slice(0, 10);

  return normalized.length > 0 ? Array.from(new Set(normalized)) : fallback;
};
