import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import {
  containsIgnoreCase,
  equalsIgnoreCase,
  inIgnoreCase,
  startsWithIgnoreCase,
  WhereCondition,
} from '../../src/config/db-dialect';
import { MenuEntity } from '../../src/home/entity/menu.entity';
import {
  canonicalizeMenuSearchName,
  normalizeMenuSearchName,
  PREFERRED_REFINED_SALT_MENU_ID,
} from '../../src/utils/menu-name.util';
import { createDbTestApp, createDbTestUser, DbTestUser } from './db-test-app';
import { insertReturningId } from './db-test-sql';
import { DB_TEST_TYPE } from './pin-db-type';

// 대소문자·와일드카드·로케일에 따라 소문자 변환이 다를 수 있는 이름. K는 켈빈 기호(소문자가 ASCII k)다.
const SPECIAL_NAMES = [
  'k푸드',
  'ZERO 콜라',
  'a_b',
  'aXb',
  '50% 할인',
  '역\\슬래시',
  'İstanbul 케밥',
  'istanbul 케밥',
  'σας',
  'ΣΑΣ',
  'Straße',
  'STRASSE',
  'ＡＢＣ 초콜릿',
  'ａｂｃ 초콜릿',
  'Crème',
  'CRÈME',
  '1K 저울',
  '1k 저울',
  'フルーツ',
];

// 메뉴 검색 결과·순서를 두 DB에서 같은 기대값으로 고정한다(#95).
// PostgreSQL은 검색 조건이 citext 비교에서 text 식(db-dialect.ts)으로 바뀌었으므로, 원래 조건과 같은 행을 찾는지와
// 마이그레이션(AddMenuSearchIndexes)의 인덱스를 실제로 쓰는지도 본다.
describe('메뉴 검색(search·searchBrand·searchInBrand)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let me: DbTestUser;

  const addMenu = async (
    name: string,
    options: {
      id?: number;
      brand?: string;
      category?: string;
      ownerId?: number;
      isDeleted?: boolean;
    } = {},
  ): Promise<number> => {
    const columns: Record<string, unknown> = {
      ...(options.id === undefined ? {} : { id: options.id }),
      data_source: options.ownerId === undefined ? 0 : 1,
      name,
      search_name: normalizeMenuSearchName(name),
      canonical_name: canonicalizeMenuSearchName(name),
      brand: options.brand ?? null,
      category: options.category ?? null,
      unit: 0,
      weight: 100,
      unit_quantity: '1인분',
      calories: 100,
      is_deleted: options.isDeleted ? 1 : 0,
      userId: options.ownerId ?? null,
    };
    const names = Object.keys(columns);
    return insertReturningId(
      dataSource,
      `INSERT INTO \`menu\` (${names.map((column) => `\`${column}\``).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      Object.values(columns),
    );
  };

  const post = async (path: string, body: object) => {
    const response = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${me.token}`)
      .send(body)
      .expect(201);
    return response.body.data;
  };

  const namesOf = (menus: Array<{ name: string }>) =>
    menus.map((menu) => menu.name);
  const search = async (input: string, limit = 20) =>
    namesOf((await post('/home/search', { input, limit })).menu_list);

  beforeAll(async () => {
    ({ app, dataSource } = await createDbTestApp());
    me = await createDbTestUser(dataSource);
    const other = await createDbTestUser(dataSource);

    await addMenu('닭가슴살 샐러드', { brand: 'Melo키친', category: '채소류' });
    await addMenu('(식약처_음식) 닭가슴살');
    await addMenu('훈제 닭가슴살 100%');
    await addMenu('BBQ 치킨', { brand: 'bbq' });
    await addMenu('황금올리브', { brand: 'BBQ' });
    await addMenu('매콤 바비큐(bbq맛)');
    await addMenu('닭가슴살(허브)');
    await addMenu('닭가슴살 스테이크', { isDeleted: true });
    await addMenu('닭가슴살 도시락', { ownerId: other.id });
    await addMenu('내 닭가슴살', { ownerId: me.id });
    // '소금(...)' 6개는 접두 조건(`소금(%`)에 걸리고 id가 정제염보다 작다.
    for (let n = 1; n <= 6; n += 1) await addMenu(`소금(산지${n})`);
    await addMenu('소금빵');
    for (const name of SPECIAL_NAMES) await addMenu(name);
    // id를 직접 넣으면 MySQL의 다음 id가 이 값 뒤로 밀리므로 맨 마지막에 넣는다.
    await addMenu('(식약처_가공) 정제염', {
      id: PREFERRED_REFINED_SALT_MENU_ID,
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('결과와 순서', () => {
    it('정확히 같은 이름(공용 → 괄호 포함)이 먼저, 나머지는 id 순이고 삭제된 메뉴·남의 메뉴는 없다', async () => {
      // 손계산: 정확·접두 조건에 걸리는 것은 '(식약처_음식) 닭가슴살'(출처 우선순위 0)과 '닭가슴살(허브)'(괄호를 떼면 같은 이름, 1).
      // 나머지 부분 일치는 우선순위가 모두 3이라 넣은 순서(id)대로다. 응답 이름에서 공용 출처 접두어는 빠진다.
      await expect(search('닭가슴살')).resolves.toEqual([
        '닭가슴살',
        '닭가슴살(허브)',
        '닭가슴살 샐러드',
        '훈제 닭가슴살 100%',
        '내 닭가슴살',
      ]);
    });

    it.each(['bbq', 'BBQ', 'bBq'])(
      '%s: 이름 부분 일치와 브랜드 정확 일치가 대소문자를 구분하지 않는다',
      async (input: string) => {
        await expect(search(input)).resolves.toEqual([
          'BBQ 치킨',
          '황금올리브',
          '매콤 바비큐(bbq맛)',
        ]);
      },
    );

    it('검색어 토큰은 이름·브랜드·분류에 나뉘어 있어도 찾는다', async () => {
      await expect(search('melo 샐러드 채소')).resolves.toEqual([
        '닭가슴살 샐러드',
      ]);
    });

    it('cursor 다음 쪽은 앞 쪽 뒤의 id부터 이어진다', async () => {
      const first = await post('/home/search', { input: '산지', limit: 2 });
      expect(namesOf(first.menu_list)).toEqual(['소금(산지1)', '소금(산지2)']);
      const second = await post('/home/search', {
        input: '산지',
        limit: 2,
        cursor: first.next_cursor,
      });
      expect(namesOf(second.menu_list)).toEqual(['소금(산지3)', '소금(산지4)']);
    });

    it('소금 검색은 실패하지 않고 정제염을 맨 앞에 둔다', async () => {
      await expect(search('소금')).resolves.toEqual([
        '정제염',
        ...[1, 2, 3, 4, 5, 6].map((n) => `소금(산지${n})`),
        '소금빵',
      ]);
    });

    it('정제염보다 id가 작은 정확 후보가 조회 개수를 넘어도 정제염이 잘리지 않는다', async () => {
      // limit 1이면 후보를 5개(1 * 4 + 1)만 읽는다. id 순으로만 읽으면 '소금(산지1~5)'에서 끝난다.
      await expect(search('소금', 1)).resolves.toEqual(['정제염']);
    });

    it('searchBrand는 대소문자만 다른 브랜드를 하나로 묶는다', async () => {
      const { brand_list } = await post('/home/searchBrand', { input: 'Bb' });
      // 대표 표기(bbq·BBQ 중 무엇인지)는 GROUP BY가 임의로 고른다.
      expect(brand_list.map((brand: string) => brand.toLowerCase())).toEqual([
        'bbq',
      ]);
    });

    it('searchInBrand는 브랜드가 정확히 같은 메뉴만 찾는다', async () => {
      // 이 쿼리는 ORDER BY가 없어 순서는 보지 않는다. 공백만 보내면 브랜드 전체를 돌려준다(빈 문자열은 DTO가 거절한다).
      const all = await post('/home/searchInBrand', {
        brand: 'Bbq',
        input: ' ',
      });
      expect(namesOf(all).sort()).toEqual(['BBQ 치킨', '황금올리브']);
      const filtered = await post('/home/searchInBrand', {
        brand: 'Bbq',
        input: '올리',
      });
      expect(namesOf(filtered)).toEqual(['황금올리브']);
    });
  });

  (DB_TEST_TYPE === 'postgres' ? it : it.skip)(
    '검색 인덱스를 추가해도 아주 긴 브랜드를 저장할 수 있다(PostgreSQL citext는 길이 제한이 없다)',
    async () => {
      // btree 인덱스는 압축 뒤에도 약 2,700바이트를 넘는 값을 거부한다. 잘 압축되지 않게 서로 다른 한글 1,500자를 쓴다.
      const brand = Array.from({ length: 1500 }, (_, index) =>
        String.fromCharCode(0xac00 + ((index * 7919) % 11172)),
      ).join('');
      await addMenu('긴 브랜드 메뉴', { brand });
      const found = await post('/home/searchInBrand', { brand, input: ' ' });
      expect(namesOf(found)).toEqual(['긴 브랜드 메뉴']);
    },
  );

  // MySQL은 helper가 원래 조건을 그대로 돌려주므로(src/config/db-dialect.spec.ts) PostgreSQL에서만 비교한다.
  const describePostgres =
    DB_TEST_TYPE === 'postgres' ? describe : describe.skip;

  describePostgres('PostgreSQL 조건', () => {
    // 작은 테이블에서도 인덱스를 쓰게 한다. 남는 선택지가 bitmap scan뿐이라 조건에 맞는 인덱스가 있을 때만 쓰인다.
    const INDEX_ONLY_SETTINGS = [
      'SET LOCAL enable_seqscan = off',
      'SET LOCAL enable_indexscan = off',
      'SET LOCAL enable_indexonlyscan = off',
    ];

    const withSettings = async <T>(
      settings: string[],
      work: (query: DataSource['query']) => Promise<T>,
    ): Promise<T> =>
      dataSource.transaction(async (manager) => {
        for (const setting of settings) await manager.query(setting);
        return work((text: string, params?: unknown[]) =>
          manager.query(text, params),
        );
      });

    const idsOf = async (
      condition: WhereCondition,
      settings: string[] = [],
    ): Promise<number[]> => {
      const [text, params] = dataSource
        .getRepository(MenuEntity)
        .createQueryBuilder('menu')
        .select('menu.id', 'id')
        .where(...condition)
        .getQueryAndParameters();
      const rows: Array<{ id: number }> = await withSettings(
        settings,
        (query) => query(text, params),
      );
      return rows.map((row) => Number(row.id)).sort((a, b) => a - b);
    };

    const expectSameRows = async (
      original: WhereCondition,
      changed: WhereCondition,
    ) => {
      const expected = await idsOf(original);
      await expect(idsOf(changed)).resolves.toEqual(expected);
      await expect(idsOf(changed, INDEX_ONLY_SETTINGS)).resolves.toEqual(
        expected,
      );
    };

    it.each([...SPECIAL_NAMES, '닭가슴살', 'bBq', '%', '_', 'S', 'i', 'K'])(
      "'%s': 새 조건이 citext 조건과 같은 행을 찾는다(전체 검사·인덱스 모두)",
      async (value: string) => {
        // 사용자가 친 역슬래시는 LIKE 이스케이프 문자라, 끝에 오면 원래 조건도 오류다. 여기서는 중간에만 있다.
        await expectSameRows(
          ['menu.name LIKE :p', { p: `%${value}%` }],
          containsIgnoreCase('menu.name', 'p', `%${value}%`),
        );
        await expectSameRows(
          ['menu.name LIKE :p', { p: `${value}%` }],
          startsWithIgnoreCase('menu.name', 'p', `${value}%`),
        );
        await expectSameRows(
          ['menu.name = :p', { p: value }],
          equalsIgnoreCase('menu.name', 'p', value),
        );
        await expectSameRows(
          ['menu.name IN (:...p)', { p: [value, '소금빵'] }],
          inIgnoreCase('menu.name', 'p', [value, '소금빵']),
        );
      },
    );

    it('세 검색 API의 쿼리가 menu 전체 검사 없이 인덱스로 실행될 수 있다', async () => {
      const captured: Array<[string, unknown[] | undefined]> = [];
      const spy = jest
        .spyOn(dataSource.logger, 'logQuery')
        .mockImplementation((text: string, params?: unknown[]) => {
          if (text.startsWith('SELECT') && text.includes('"menu" "menu"')) {
            captured.push([text, params]);
          }
        });
      try {
        await search('닭가슴살');
        await search('닭가슴살 샐러드');
        await search('bbq');
        await post('/home/searchBrand', { input: 'bbq' });
        await post('/home/searchInBrand', { brand: 'bbq', input: ' ' });
        await post('/home/searchInBrand', { brand: 'bbq', input: '올리브' });
      } finally {
        spy.mockRestore();
      }

      const plans = await withSettings(INDEX_ONLY_SETTINGS, async (query) => {
        const texts: string[] = [];
        for (const [text, params] of captured) {
          const rows: Array<{ 'QUERY PLAN': string }> = await query(
            `EXPLAIN ${text}`,
            params,
          );
          texts.push(rows.map((row) => row['QUERY PLAN']).join('\n'));
        }
        return texts;
      });

      expect(plans.length).toBeGreaterThanOrEqual(6);
      // 조건에 맞는 인덱스가 없으면 Seq Scan이나, 인덱스를 처음부터 끝까지 읽는 Index Scan이 나온다.
      for (const plan of plans) {
        expect(plan).not.toMatch(
          /(?:Seq Scan|Index (?:Only )?Scan using \S+) on menu\b/,
        );
      }
      const usedIndexes = new Set(
        plans.join('\n').match(/IDX_menu_\w+_(?:trgm|lower)/g),
      );
      expect([...usedIndexes].sort()).toEqual([
        'IDX_menu_brand_lower',
        'IDX_menu_brand_trgm',
        'IDX_menu_canonical_name_trgm',
        'IDX_menu_category_trgm',
        'IDX_menu_name_lower',
        'IDX_menu_name_trgm',
        'IDX_menu_search_name_trgm',
      ]);
    });
  });
});
