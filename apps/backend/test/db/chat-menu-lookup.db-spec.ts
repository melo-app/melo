import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { ChatGenericMenuMatcher } from '../../src/chat/chat-generic-menu-matcher';
import {
  emptyIntentConditionGroup,
  emptyNutritionConstraints,
  ParsedChatIntent,
} from '../../src/chat/chat-intent.util';
import { buildNormalizedMenuNameSqlExpression } from '../../src/chat/chat-meal-record-menu-name.util';
import { ChatMealRecorder } from '../../src/chat/chat-meal-recorder';
import { ChatRecommendationCandidateFinder } from '../../src/chat/chat-recommendation-candidate-finder';
import { normalizeCompactText } from '../../src/chat/menu-text-similarity.util';
import { MenuEntity } from '../../src/home/entity/menu.entity';
import { createDbTestApp, createDbTestUser, DbTestUser } from './db-test-app';
import { clearMenus, insertTestMenu, TestMenuOptions } from './menu-fixture';
import { DB_TEST_TYPE } from './pin-db-type';
import {
  expressionIndexesIn,
  explainMenuQueries,
  INDEX_ONLY_SETTINGS,
  MENU_FULL_SCAN,
  withPostgresSettings,
} from './postgres-plan';

type MatchOptions = { exactOnly?: boolean; disableDefaultNamePrefix?: boolean };

// 채팅 식사 기록·일반 메뉴 매칭·추천 후보·브랜드 추가 요청의 메뉴 조회 결과와 순서를 두 DB에서 같은 기대값으로 고정한다(#98).
// PostgreSQL은 조건식이 citext 비교에서 text 식(db-dialect.ts)으로 바뀌었다. 조건식 하나하나가 원래 조건과 같은 행을 찾는지는
// menu-search.db-spec.ts가 보고, 여기서는 조회 전체의 결과와 인덱스(AddMenuNormalizedNameIndexes 포함) 사용을 본다.
describe('채팅·브랜드 요청의 메뉴 조회', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let me: DbTestUser;

  const addMenu = (name: string, options?: TestMenuOptions) =>
    insertTestMenu(dataSource, name, options);
  const namesOf = (menus: MenuEntity[]) => menus.map((menu) => menu.name);

  const intentOf = (
    overrides: Partial<ParsedChatIntent> = {},
  ): ParsedChatIntent => ({
    normalized_request: null,
    meal_time: null,
    desired_brand: null,
    desired_category: null,
    nutrition_focus: [],
    amount_preference: null,
    keywords: [],
    include: emptyIntentConditionGroup(),
    exclude: emptyIntentConditionGroup(),
    nutrition_constraints: emptyNutritionConstraints(),
    ...overrides,
  });

  const mentioned = async (text: string, names: string[]) =>
    namesOf(
      await app
        .get(ChatMealRecorder)
        .findMealRecordMenusMentionedExactlyInText(me.id, text, names),
    );

  // 벡터 검색 앞뒤에서 부르는 비공개 단계. 벡터가 꺼진 테스트에서는 공개 메서드로 닿지 않아 바로 부른다.
  const match = async (
    name: string,
    options: MatchOptions = {},
    brand: string | null = null,
    overrides: Partial<ParsedChatIntent> = {},
  ): Promise<string | null> => {
    const matcher = app.get(ChatGenericMenuMatcher) as unknown as {
      findGenericCandidateMenuByKeywordFallback(
        userId: number,
        candidate: object,
        intent: ParsedChatIntent,
        supportedBrandKeys: Set<string>,
        options: MatchOptions,
      ): Promise<MenuEntity | null>;
    };
    const menu = await matcher.findGenericCandidateMenuByKeywordFallback(
      me.id,
      { name, originalName: null, brand, category: null },
      intentOf({ desired_brand: brand, ...overrides }),
      new Set(brand ? [normalizeCompactText(brand)] : []),
      options,
    );
    return menu?.name ?? null;
  };

  const matchedBrands = async (brands: string[]) => {
    const found = await app
      .get(ChatRecommendationCandidateFinder)
      .findMatchedMenuBrands(me.id, brands);
    // 호출부처럼 소문자로 바꿔 중복을 없앤 값으로 본다. 대소문자만 다른 표기는 PostgreSQL에서만 각각 나온다.
    return [...new Set(found.map(normalizeCompactText))].sort();
  };

  const sqlCandidates = async (overrides: Partial<ParsedChatIntent>) =>
    namesOf(
      await app
        .get(ChatRecommendationCandidateFinder)
        .getSqlCandidateMenus(me.id, intentOf(overrides)),
      // 이 쿼리는 ORDER BY가 없어 순서는 보지 않는다.
    ).sort();

  const requestBrand = async (input: string) =>
    (
      await request(app.getHttpServer())
        .post('/home/brandAddRequest')
        .set('Authorization', `Bearer ${me.token}`)
        .send({ input })
    ).status;

  beforeAll(async () => {
    ({ app, dataSource } = await createDbTestApp());
    me = await createDbTestUser(dataSource);
    const other = await createDbTestUser(dataSource);
    await clearMenus(dataSource);

    await addMenu('김치 찌개', { calories: 300 });
    await addMenu('(식약처_음식) 김치찌개', { calories: 500, protein: 20 });
    await addMenu('(식약처_가공) 김치찌개', { calories: 200, protein: 5 });
    await addMenu('(식약처_음식) 매콤 김치찌개 정식');
    await addMenu('김치');
    await addMenu('달걀 후라이', { category: '부침류' });
    await addMenu('치즈 피자', { brand: 'Melo피자', category: '피자류' });
    await addMenu('bbq 치킨', { brand: 'BBQ', category: '튀김류' });
    await addMenu('황금 치킨', { brand: 'bbq', category: '튀김류' });
    await addMenu('내 수제 치킨', { ownerId: me.id, brand: '우리집' });
    await addMenu('남의 김치찌개 치킨', { ownerId: other.id, brand: '옆집' });
    await addMenu('없앤 치킨', { isDeleted: true, brand: '폐업한집' });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('식사 기록: 문장에 이름이 그대로 나온 메뉴', () => {
    it('이름이 긴 순서, 같으면 id 순이고 공백·출처 접두어를 무시한다', async () => {
      // 손계산: '김치찌개'를 포함하고 문장에도 이름 전체가 나오는 것은 공백·접두어를 뺀 이름이 '김치찌개'인 셋이다.
      // '매콤 김치찌개 정식'은 문장에 없는 글자가 있어 빠지고, '김치'는 '김치찌개'를 포함하지 않아 후보가 아니다.
      await expect(
        mentioned('점심에 김치찌개 먹었어', ['김치찌개']),
      ).resolves.toEqual([
        '김치 찌개',
        '(식약처_음식) 김치찌개',
        '(식약처_가공) 김치찌개',
      ]);
    });

    it('여러 메뉴, 계란/달걀·후라이/프라이 표기, 대소문자, 2글자 이름', async () => {
      await expect(
        mentioned('계란프라이랑 BBQ치킨, 김치', [
          '계란프라이',
          'BBQ치킨',
          '김치',
        ]),
      ).resolves.toEqual(['달걀 후라이', 'bbq 치킨', '김치']);
    });

    it('남의 개인 메뉴와 삭제된 메뉴는 나오지 않는다', async () => {
      await expect(
        mentioned('없앤 치킨, 남의 김치찌개 치킨, 내 수제 치킨', ['치킨']),
      ).resolves.toEqual(['내 수제 치킨']);
    });
  });

  describe('일반 메뉴 매칭', () => {
    it('정규화한 이름이 같으면 (식약처_음식)을 먼저, 범위를 풀면 짧은 이름을 먼저 고른다', async () => {
      await expect(match('김치찌개')).resolves.toBe('(식약처_음식) 김치찌개');
      await expect(
        match('김치찌개', { disableDefaultNamePrefix: true }),
      ).resolves.toBe('김치 찌개');
    });

    it('영양 조건을 함께 건다', async () => {
      const limits = { ...emptyNutritionConstraints(), max_calories: 250 };
      await expect(
        match('김치찌개', {}, null, { nutrition_constraints: limits }),
      ).resolves.toBe('(식약처_가공) 김치찌개');
    });

    it('표기와 대소문자가 달라도 정확 일치로 찾는다', async () => {
      await expect(match('계란 프라이', { exactOnly: true })).resolves.toBe(
        '달걀 후라이',
      );
      await expect(match('BBQ 치킨', { exactOnly: true })).resolves.toBe(
        'bbq 치킨',
      );
    });

    it('정확히 같은 이름이 없으면 부분 일치로 찾고, exactOnly면 찾지 않는다', async () => {
      await expect(match('매콤 김치찌개')).resolves.toBe(
        '(식약처_음식) 매콤 김치찌개 정식',
      );
      await expect(
        match('매콤 김치찌개', { exactOnly: true }),
      ).resolves.toBeNull();
      // 이름에는 있지만 (식약처_음식)이 아니면 범위를 풀 때만 나온다.
      await expect(match('피자')).resolves.toBeNull();
      await expect(
        match('피자', { disableDefaultNamePrefix: true }),
      ).resolves.toBe('치즈 피자');
    });

    it('브랜드가 있으면 그 브랜드(대소문자 무시) 안에서만 찾는다', async () => {
      // 브랜드 'BBQ'의 'bbq 치킨'(6글자)과 'bbq'의 '황금 치킨'(5글자)이 모두 후보이고, 짧은 이름을 고른다.
      await expect(match('치킨', {}, 'bBq')).resolves.toBe('황금 치킨');
      await expect(match('치즈 피자', {}, 'bbq')).resolves.toBeNull();
      await expect(match('치즈 피자', {}, 'MELO')).resolves.toBe('치즈 피자');
    });
  });

  it('브랜드 확인은 대소문자를 무시하고, 남의 개인 메뉴·삭제된 메뉴의 브랜드는 없다고 본다', async () => {
    await expect(matchedBrands(['Bbq'])).resolves.toEqual(['bbq']);
    await expect(matchedBrands(['melo', '우리집'])).resolves.toEqual([
      'melo피자',
      '우리집',
    ]);
    await expect(matchedBrands(['옆집', '폐업한집'])).resolves.toEqual([]);
  });

  it('레거시 추천 후보는 브랜드·분류(분류, 이름, 브랜드 중 하나)로 거르고, 없으면 전체를 돌려준다', async () => {
    await expect(sqlCandidates({ desired_brand: 'Bbq' })).resolves.toEqual([
      'bbq 치킨',
      '황금 치킨',
    ]);
    await expect(sqlCandidates({ desired_category: '피자' })).resolves.toEqual([
      '치즈 피자',
    ]);
    await expect(
      sqlCandidates({ desired_brand: 'bbq', desired_category: '황금' }),
    ).resolves.toEqual(['황금 치킨']);
    await expect(
      sqlCandidates({ desired_brand: '없는브랜드' }),
    ).resolves.toHaveLength(10);
  });

  it('브랜드 추가 요청은 공용 메뉴에 이미 있는 브랜드(대소문자 무시)만 409로 거절한다', async () => {
    await expect(requestBrand('Bbq')).resolves.toBe(409);
    // 부분 일치, 개인 메뉴에만 있는 브랜드, 삭제된 메뉴의 브랜드는 새 브랜드다.
    await expect(requestBrand('Melo')).resolves.toBe(201);
    await expect(requestBrand('우리집')).resolves.toBe(201);
    await expect(requestBrand('폐업한집')).resolves.toBe(201);
  });

  const describePostgres =
    DB_TEST_TYPE === 'postgres' ? describe : describe.skip;

  describePostgres('PostgreSQL 인덱스', () => {
    it('브랜드 확인을 뺀 조회가 menu 전체 검사 없이 인덱스로 실행될 수 있다', async () => {
      const plans = await explainMenuQueries(dataSource, async () => {
        await mentioned('김치찌개랑 bbq치킨', ['김치찌개', 'bbq치킨']);
        await match('없는메뉴이름');
        await match('없는메뉴이름', { disableDefaultNamePrefix: true });
        await match('없는메뉴이름', {}, 'bbq');
        await sqlCandidates({ desired_brand: 'bbq' });
        await sqlCandidates({ desired_category: '튀김류' });
        await requestBrand('bbq');
      });

      expect(plans.length).toBeGreaterThanOrEqual(12);
      for (const plan of plans) expect(plan).not.toMatch(MENU_FULL_SCAN);
      expect(expressionIndexesIn(plans)).toEqual(
        expect.arrayContaining([
          'IDX_menu_brand_lower',
          'IDX_menu_brand_trgm',
          'IDX_menu_category_trgm',
          'IDX_menu_name_lower',
          'IDX_menu_name_trgm',
          'IDX_menu_normalized_name_hash',
          'IDX_menu_normalized_name_trgm',
        ]),
      );
    });

    // 대소문자·와일드카드·로케일에 따라 소문자 변환이 다를 수 있는 이름. 위 테스트의 기대값이 바뀌지 않게 여기서 넣는다.
    beforeAll(async () => {
      for (const name of [
        'a_b',
        'aXb',
        '50% 할인',
        'İstanbul',
        'ΣΑΣ',
        'Straße',
        '1K 저울',
      ]) {
        await addMenu(name);
      }
    });

    it.each([
      '김치찌개',
      '김치',
      '달걀프라이',
      'bbq치킨',
      'a_b',
      '50%',
      'i̇stanbul',
      'σας',
      'straße',
      '1k저울',
    ])(
      "'%s': 정규화 이름 인덱스로 찾은 행이 전체 검사와 같다",
      async (value) => {
        const idsOf = async (operator: string, p: string, settings: string[]) =>
          withPostgresSettings(dataSource, settings, async (query) => {
            const rows: Array<{ id: number }> = await query(
              `SELECT id FROM menu WHERE ${buildNormalizedMenuNameSqlExpression('menu')} ${operator} $1 ORDER BY id`,
              [p],
            );
            return rows.map((row) => row.id);
          });

        for (const [operator, p] of [
          ['=', value],
          ['LIKE', `%${value}%`],
        ]) {
          const scanned = await idsOf(operator, p, [
            'SET LOCAL enable_bitmapscan = off',
            'SET LOCAL enable_indexscan = off',
          ]);
          await expect(
            idsOf(operator, p, INDEX_ONLY_SETTINGS),
          ).resolves.toEqual(scanned);
        }
      },
    );
  });
});
