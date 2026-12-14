import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import {
  caseSensitiveText,
  containsIgnoreCase,
  likeLiteral,
  startsWithIgnoreCase,
} from '../config/db-dialect';
import { MenuEntity } from '../home/entity/menu.entity';
import { MenuVectorService } from '../vector/menu-vector.service';
import { normalizeCompactText } from './menu-text-similarity.util';
import {
  IntentConditionGroup,
  NutritionConstraints,
  ParsedChatIntent,
} from './chat-intent.util';
import {
  getEffectiveCarbs,
  getEffectiveFat,
} from './chat-recommendation-score.util';
import { ChatTimingLogger } from './chat-gemini-caller';

// 채팅 추천 후보 조회·필터. 분리 지도(#23)의 "03 추천 후보 조회·필터" 묶음(#59에서 ChatService에서 옮김).
// 벡터·SQL 후보 조회(getVectorCandidateMenus·getSqlCandidateMenus), 의도 필터(applyIntentFilters·matches*),
// 브랜드·사이드 메뉴 판정, 벡터·재정렬 설정 getter, 메뉴 id 조회(getMenusByIds)를 맡는다.
// 묶음 11(ChatGenericMenuMatcher)이 이 provider를 주입받아 부른다(의존은 11 → 03 한 방향, #59 결정).
// 후보 조회를 조립하는 getCandidateMenus는 묶음 11과 타임존 함수를 함께 써서 ChatService에 남아 있다(#59 결정).

export const DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX = '(식약처_음식)';

@Injectable()
export class ChatRecommendationCandidateFinder {
  constructor(
    @InjectRepository(MenuEntity)
    private readonly menuRepository: Repository<MenuEntity>,
    @Optional()
    private readonly menuVectorService?: MenuVectorService,
  ) {}

  async getVectorCandidateMenus(
    userId: number,
    intent: ParsedChatIntent,
    input: string,
    timing?: ChatTimingLogger,
  ): Promise<MenuEntity[]> {
    if (!this.isVectorSearchEnabled() || !this.menuVectorService) {
      timing?.mark('vector_search_skipped');
      return [];
    }

    try {
      const vectorResults = await this.menuVectorService.searchMenusByText(
        this.buildVectorRecommendationQuery(input, intent),
        {
          userId,
          limit: this.getVectorCandidateLimit(),
          brands: this.getVectorFilters([
            intent.desired_brand,
            ...intent.include.brands,
          ]),
          category: this.getSingleVectorFilter([
            intent.desired_category,
            ...intent.include.categories,
          ]),
          namePrefix: this.shouldUseDefaultRecommendationMenuScope(intent)
            ? DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX
            : null,
          maxCalories: intent.nutrition_constraints.max_calories,
          minProtein: intent.nutrition_constraints.min_protein,
        },
      );
      timing?.mark('vector_search_completed', {
        resultCount: vectorResults.length,
      });
      const menuIds = vectorResults.map((result) => result.menuId);

      if (menuIds.length === 0) {
        return [];
      }

      const menus = await this.getMenusByIds(userId, menuIds);
      timing?.mark('vector_mysql_detail_loaded', {
        menuCount: menus.length,
      });
      return menus;
    } catch (error) {
      console.warn('[CHAT] vector candidate search failed, fallback to mysql', {
        message: error instanceof Error ? error.message : String(error),
      });

      return [];
    }
  }

  async getMenusByIds(
    userId: number,
    menuIds: number[],
  ): Promise<MenuEntity[]> {
    if (menuIds.length === 0) {
      return [];
    }

    const menus = await this.menuRepository
      .createQueryBuilder('menu')
      .leftJoinAndSelect('menu.user', 'user')
      .where('menu.id IN (:...menuIds)', { menuIds })
      .andWhere(
        new Brackets((qb) => {
          qb.where('user.id IS NULL').orWhere('user.id = :userId', { userId });
        }),
      )
      .andWhere('menu.is_deleted = :isDeleted', { isDeleted: 0 })
      .getMany();
    const menuMap = new Map(menus.map((menu) => [menu.id, menu]));

    return menuIds
      .map((menuId) => menuMap.get(menuId))
      .filter((menu): menu is MenuEntity => !!menu);
  }

  async getSqlCandidateMenus(
    userId: number,
    intent: ParsedChatIntent,
  ): Promise<MenuEntity[]> {
    // 공용 메뉴 + 사용자가 직접 등록한 메뉴를 함께 추천 후보로 사용합니다.
    const builder = this.menuRepository
      .createQueryBuilder('menu')
      .leftJoinAndSelect('menu.user', 'user')
      .where(
        new Brackets((qb) => {
          qb.where('user.id IS NULL').orWhere('user.id = :userId', { userId });
        }),
      );
    builder.andWhere('menu.is_deleted = :isDeleted', { isDeleted: 0 });

    const brandFilters = Array.from(
      new Set(
        [intent.desired_brand, ...intent.include.brands].filter(
          (brand): brand is string => !!brand,
        ),
      ),
    );
    const categoryFilters = Array.from(
      new Set(
        [intent.desired_category, ...intent.include.categories].filter(
          (category): category is string => !!category,
        ),
      ),
    );

    if (this.shouldUseDefaultRecommendationMenuScope(intent)) {
      builder.andWhere(
        ...startsWithIgnoreCase(
          'menu.name',
          'defaultMenuNamePrefix',
          `${likeLiteral(DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX)}%`,
        ),
      );
    }

    // 브랜드가 지정된 경우 우선 브랜드 필터를 걸어 관련 메뉴만 남깁니다.
    if (brandFilters.length > 0) {
      builder.andWhere(
        new Brackets((qb) => {
          brandFilters.forEach((brand, index) => {
            const condition = containsIgnoreCase(
              'menu.brand',
              `brand${index}`,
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

    // 카테고리가 지정된 경우도 우선 필터링합니다.
    if (categoryFilters.length > 0) {
      builder.andWhere(
        new Brackets((qb) => {
          categoryFilters.forEach((category, index) => {
            const parameterName = `category${index}`;
            const pattern = `%${category}%`;
            const condition = `(${['menu.category', 'menu.name', 'menu.brand']
              .map(
                (column) =>
                  containsIgnoreCase(column, parameterName, pattern)[0],
              )
              .join(' OR ')})`;

            if (index === 0) {
              qb.where(condition, { [parameterName]: pattern });
              return;
            }

            qb.orWhere(condition, { [parameterName]: pattern });
          });
        }),
      );
    }

    // 브랜드/카테고리 필터 결과가 0건이면 추천이 사라지지 않도록 전체 후보로 한 번 더 fallback 합니다.
    const menus = await builder.getMany();
    if (
      menus.length > 0 ||
      (brandFilters.length === 0 && categoryFilters.length === 0)
    ) {
      return menus;
    }

    return await this.menuRepository
      .createQueryBuilder('menu')
      .leftJoinAndSelect('menu.user', 'user')
      .where(
        new Brackets((qb) => {
          qb.where('user.id IS NULL').orWhere('user.id = :userId', { userId });
        }),
      )
      .andWhere('menu.is_deleted = :isDeleted', { isDeleted: 0 })
      .getMany();
  }

  private shouldUseDefaultRecommendationMenuScope(
    _intent: ParsedChatIntent,
  ): boolean {
    return false;
  }

  private buildVectorRecommendationQuery(
    input: string,
    intent: ParsedChatIntent,
  ): string {
    const parts = [
      input,
      intent.normalized_request
        ? `정규화 요청: ${intent.normalized_request}`
        : null,
      intent.desired_brand ? `브랜드: ${intent.desired_brand}` : null,
      intent.desired_category ? `카테고리: ${intent.desired_category}` : null,
      intent.amount_preference
        ? `식사량 선호: ${this.toAmountPreferenceText(intent.amount_preference)}`
        : null,
      intent.nutrition_focus.length > 0
        ? `영양 포커스: ${intent.nutrition_focus.join(', ')}`
        : null,
      intent.keywords.length > 0
        ? `키워드: ${intent.keywords.join(', ')}`
        : null,
      intent.include.menu_names.length > 0
        ? `포함 메뉴: ${intent.include.menu_names.join(', ')}`
        : null,
      intent.include.keywords.length > 0
        ? `포함 키워드: ${intent.include.keywords.join(', ')}`
        : null,
      this.shouldPreferMainMenuForRecommendation(intent)
        ? [
            '추천 범위: 브랜드의 한 끼 식사용 메인 메뉴만 우선한다.',
            '음료, 커피, 디저트, 사이드, 감자튀김, 너겟, 치즈스틱, 소스, 토핑, 추가 옵션은 제외한다.',
          ].join('\n')
        : null,
    ];

    return parts.filter((value): value is string => !!value).join('\n');
  }

  filterRecommendationMainMenuCandidates(
    menus: MenuEntity[],
    intent: ParsedChatIntent,
  ): MenuEntity[] {
    const brandFilteredMenus = this.filterMenusByBrandIntent(menus, intent);

    if (!this.shouldPreferMainMenuForRecommendation(intent)) {
      return brandFilteredMenus;
    }

    const filteredMenus = brandFilteredMenus.filter(
      (menu) => !this.isLikelySideDrinkOrDessertMenu(menu),
    );

    return filteredMenus;
  }

  private filterMenusByBrandIntent(
    menus: MenuEntity[],
    intent: ParsedChatIntent,
  ): MenuEntity[] {
    const brandFilters = this.getIntentBrandFilters(intent);

    if (brandFilters.length === 0) {
      return menus;
    }

    const filteredMenus = menus.filter((menu) =>
      this.matchesAnyTerm(menu.brand, brandFilters),
    );

    return filteredMenus.length > 0 ? filteredMenus : menus;
  }

  shouldPreferMainMenuForRecommendation(intent: ParsedChatIntent): boolean {
    return (
      (this.hasBrandIntent(intent) || intent.amount_preference !== null) &&
      !this.isExplicitSideDrinkOrDessertRequest(intent)
    );
  }

  hasBrandIntent(intent: ParsedChatIntent): boolean {
    return !!intent.desired_brand || intent.include.brands.length > 0;
  }

  async hasUnsupportedBrandRecommendation(
    userId: number,
    intent: ParsedChatIntent,
  ): Promise<boolean> {
    const brandFilters = this.getIntentBrandFilters(intent);

    if (brandFilters.length === 0) {
      return false;
    }

    const matchedBrands = await this.findMatchedMenuBrands(
      userId,
      brandFilters,
    );

    return matchedBrands.length === 0;
  }

  toUnsupportedBrandGenericIntent(intent: ParsedChatIntent): ParsedChatIntent {
    return {
      ...intent,
      desired_brand: null,
      include: {
        ...intent.include,
        brands: [],
      },
    };
  }

  async findMatchedMenuBrands(
    userId: number,
    brandFilters: string[],
  ): Promise<string[]> {
    if (brandFilters.length === 0) {
      return [];
    }

    // 브랜드 표기마다 한 행씩 읽는다. 대소문자만 다른 표기는 MySQL에서는 한 행, PostgreSQL에서는 각각 한 행이지만,
    // 아래 비교와 호출부가 모두 normalizeCompactText(소문자)로 보므로 결과는 같다(#98).
    const brandColumn = caseSensitiveText('menu.brand');
    const rows = await this.menuRepository
      .createQueryBuilder('menu')
      .leftJoin('menu.user', 'user')
      .select(brandColumn, 'brand')
      .where('menu.brand IS NOT NULL')
      .andWhere(`${brandColumn} != :emptyBrand`, { emptyBrand: '' })
      .andWhere('menu.is_deleted = :isDeleted', { isDeleted: 0 })
      .andWhere(
        new Brackets((qb) => {
          qb.where('user.id IS NULL').orWhere('user.id = :userId', { userId });
        }),
      )
      .groupBy(brandColumn)
      .getRawMany<{ brand: string }>();

    const normalizedFilters = brandFilters
      .map((brand) => normalizeCompactText(brand))
      .filter((brand) => brand.length > 0);

    if (normalizedFilters.length === 0) {
      return [];
    }

    return rows
      .map((row) => row.brand)
      .filter((brand): brand is string => !!brand)
      .filter((brand) => {
        const normalizedBrand = normalizeCompactText(brand);

        return normalizedFilters.some(
          (filter) =>
            normalizedBrand === filter ||
            normalizedBrand.includes(filter) ||
            (filter.includes(normalizedBrand) &&
              normalizedBrand.length >= 4 &&
              normalizedBrand.length / filter.length >= 0.6),
        );
      });
  }

  getIntentBrandFilters(intent: ParsedChatIntent): string[] {
    return Array.from(
      new Set(
        [intent.desired_brand, ...intent.include.brands]
          .map((brand) => brand?.trim())
          .filter((brand): brand is string => !!brand),
      ),
    );
  }

  private isExplicitSideDrinkOrDessertRequest(
    intent: ParsedChatIntent,
  ): boolean {
    const text = normalizeCompactText(
      [
        intent.normalized_request,
        intent.desired_category,
        ...intent.keywords,
        ...intent.include.categories,
        ...intent.include.menu_names,
        ...intent.include.keywords,
      ]
        .filter((value): value is string => !!value)
        .join(' '),
    );

    if (!text) {
      return false;
    }

    return [
      '음료',
      '주류',
      '술',
      '마실',
      '콜라',
      '사이다',
      '커피',
      '라떼',
      '에이드',
      '주스',
      '쥬스',
      '쉐이크',
      '스무디',
      '하이볼',
      '맥주',
      '소주',
      '와인',
      '칵테일',
      '레몬진',
      '디저트',
      '아이스크림',
      '쿠키',
      '사이드',
      '감튀',
      '감자튀김',
      '프라이',
      '너겟',
      '치즈스틱',
      '텐더',
      '윙',
      '소스',
    ].some((keyword) => text.includes(keyword));
  }

  private isLikelySideDrinkOrDessertMenu(menu: MenuEntity): boolean {
    const name = normalizeCompactText(menu.name);
    const category = normalizeCompactText(menu.category ?? '');
    const text = `${name} ${category}`;

    if (
      this.getSideDrinkOrDessertMenuTerms().some((keyword) =>
        text.includes(normalizeCompactText(keyword)),
      )
    ) {
      return true;
    }

    const mainMenuIndicators = [
      '버거',
      '샌드위치',
      '샌드',
      '랩',
      '덮밥',
      '도시락',
      '비빔밥',
      '볶음밥',
      '국밥',
      '찌개',
      '탕',
      '면',
      '라면',
      '파스타',
      '피자',
      '샐러드',
      '정식',
      '세트',
    ];

    if (mainMenuIndicators.some((keyword) => text.includes(keyword))) {
      return false;
    }

    return false;
  }

  private getSideDrinkOrDessertMenuTerms(): string[] {
    return [
      '음료',
      '주류',
      '술',
      '콜라',
      '사이다',
      '제로',
      '탄산',
      '커피',
      '아메리카노',
      '라떼',
      '에이드',
      '주스',
      '쥬스',
      '쉐이크',
      '스무디',
      '하이볼',
      '맥주',
      '소주',
      '와인',
      '칵테일',
      '레몬진',
      '순하리',
      '처음처럼',
      '참이슬',
      '카스',
      '테라',
      '클라우드',
      '막걸리',
      '디저트',
      '아이스크림',
      '쿠키',
      '애플파이',
      '케이크',
      '사이드',
      '감튀',
      '감자튀김',
      '프렌치프라이',
      '프라이',
      '너겟',
      '치즈스틱',
      '해쉬브라운',
      '코울슬로',
      '콘샐러드',
      '너겟킹',
      '어니언링',
      '치즈볼',
      '모짜볼',
      '스낵',
      '윙',
      '봉',
      '텐더',
      '소스',
      '디핑',
      '토핑',
      '추가',
    ];
  }

  toAmountPreferenceText(
    amountPreference: ParsedChatIntent['amount_preference'],
  ): string {
    switch (amountPreference) {
      case 'light':
        return '가볍게 먹기, 부담 적은 메뉴, 저칼로리';
      case 'hearty':
        return '든든하게 먹기, 포만감 있는 메뉴';
      case 'regular':
        return '일반적인 한 끼';
      default:
        return '';
    }
  }

  private getSingleVectorFilter(values: Array<string | null>): string | null {
    const uniqueValues = this.getVectorFilters(values);

    return uniqueValues.length === 1 ? uniqueValues[0] : null;
  }

  private getVectorFilters(values: Array<string | null>): string[] {
    return Array.from(
      new Set(
        values
          .map((value) => value?.trim())
          .filter((value): value is string => !!value),
      ),
    );
  }

  isVectorSearchEnabled(): boolean {
    return ['1', 'true', 'yes', 'y'].includes(
      (process.env.VECTOR_SEARCH_ENABLED ?? '').toLowerCase(),
    );
  }

  private getVectorCandidateLimit(): number {
    const parsed = Number(process.env.VECTOR_CANDIDATE_LIMIT ?? 500);

    if (!Number.isFinite(parsed)) {
      return 500;
    }

    return Math.max(10, Math.min(Math.floor(parsed), 2000));
  }

  getVectorSearchMinResult(): number {
    const parsed = Number(process.env.VECTOR_SEARCH_MIN_RESULT ?? 30);

    if (!Number.isFinite(parsed)) {
      return 30;
    }

    return Math.max(1, Math.floor(parsed));
  }

  shouldSkipIntentFilters(): boolean {
    return ['1', 'true', 'yes', 'y'].includes(
      (process.env.CHAT_SKIP_INTENT_FILTERS ?? '').toLowerCase(),
    );
  }

  isGeminiMenuRerankEnabled(): boolean {
    const value = process.env.GEMINI_MENU_RERANK_ENABLED;

    if (value === undefined) {
      return true;
    }

    return ['1', 'true', 'yes', 'y'].includes(value.toLowerCase());
  }

  getGeminiRerankCandidateLimit(): number {
    const parsed = Number(process.env.GEMINI_MENU_RERANK_CANDIDATE_LIMIT ?? 30);

    if (!Number.isFinite(parsed)) {
      return 30;
    }

    return Math.max(10, Math.min(Math.floor(parsed), 50));
  }

  applyIntentFilters(
    menus: MenuEntity[],
    intent: ParsedChatIntent,
  ): MenuEntity[] {
    return menus.filter((menu) => {
      if (!this.matchesIncludeConditions(menu, intent.include)) {
        return false;
      }

      if (this.matchesExcludeConditions(menu, intent.exclude)) {
        return false;
      }

      return this.matchesNutritionConstraints(
        menu,
        intent.nutrition_constraints,
      );
    });
  }

  private matchesIncludeConditions(
    menu: MenuEntity,
    include: IntentConditionGroup,
  ): boolean {
    return (
      (include.brands.length === 0 ||
        this.matchesAnyTerm(menu.brand, include.brands)) &&
      (include.categories.length === 0 ||
        this.matchesAnyMenuText(menu, include.categories)) &&
      (include.menu_names.length === 0 ||
        this.matchesAnyMenuText(menu, include.menu_names, 'name')) &&
      this.matchesAllMenuText(menu, include.keywords)
    );
  }

  private matchesExcludeConditions(
    menu: MenuEntity,
    exclude: IntentConditionGroup,
  ): boolean {
    return (
      this.matchesAnyTerm(menu.brand, exclude.brands) ||
      this.matchesAnyMenuText(menu, exclude.categories) ||
      this.matchesAnyMenuText(menu, exclude.menu_names, 'name') ||
      this.matchesAnyMenuText(menu, exclude.keywords)
    );
  }

  relaxSoftIncludeConditions(intent: ParsedChatIntent): ParsedChatIntent {
    return {
      ...intent,
      include: {
        brands: [...intent.include.brands],
        categories: [],
        menu_names: [],
        keywords: [],
      },
    };
  }

  matchesNutritionConstraints(
    menu: MenuEntity,
    constraints: NutritionConstraints,
  ): boolean {
    if (
      constraints.max_calories !== null &&
      (menu.calories ?? 0) > constraints.max_calories
    ) {
      return false;
    }

    if (
      constraints.min_calories !== null &&
      (menu.calories ?? 0) < constraints.min_calories
    ) {
      return false;
    }

    if (
      constraints.min_protein !== null &&
      (menu.protein ?? 0) < constraints.min_protein
    ) {
      return false;
    }

    if (
      constraints.max_carbs !== null &&
      getEffectiveCarbs(menu) > constraints.max_carbs
    ) {
      return false;
    }

    if (
      constraints.max_sugars !== null &&
      (menu.sugars ?? 0) > constraints.max_sugars
    ) {
      return false;
    }

    if (
      constraints.max_fat !== null &&
      getEffectiveFat(menu) > constraints.max_fat
    ) {
      return false;
    }

    if (
      constraints.max_sodium !== null &&
      (menu.sodium ?? 0) > constraints.max_sodium
    ) {
      return false;
    }

    if (constraints.caffeine_allowed === false && (menu.caffeine ?? 0) > 0) {
      return false;
    }

    return true;
  }

  hasHardNutritionConstraints(intent: ParsedChatIntent): boolean {
    const constraints = intent.nutrition_constraints;

    return (
      constraints.max_calories !== null ||
      constraints.min_calories !== null ||
      constraints.min_protein !== null ||
      constraints.max_carbs !== null ||
      constraints.max_sugars !== null ||
      constraints.max_fat !== null ||
      constraints.max_sodium !== null ||
      constraints.caffeine_allowed !== null
    );
  }

  private matchesAnyTerm(value: string | null | undefined, terms: string[]) {
    return terms.some((term) => this.matchesTerm(value, term));
  }

  private matchesTerm(value: string | null | undefined, term: string) {
    return (value ?? '').toLowerCase().includes(term.toLowerCase());
  }

  private matchesAllMenuText(menu: MenuEntity, terms: string[]) {
    return terms.every((term) => this.matchesMenuText(menu, term));
  }

  private matchesAnyMenuText(
    menu: MenuEntity,
    terms: string[],
    scope: 'all' | 'name' = 'all',
  ) {
    return terms.some((term) => this.matchesMenuText(menu, term, scope));
  }

  private matchesMenuText(
    menu: MenuEntity,
    term: string,
    scope: 'all' | 'name' = 'all',
  ) {
    const text =
      scope === 'name'
        ? menu.name
        : `${menu.name} ${menu.brand ?? ''} ${menu.category ?? ''}`;

    return text.toLowerCase().includes(term.toLowerCase());
  }
}
