import type { DbType } from './db-type';

// 대소문자를 무시하는 문자열 조건 helper(#95). DB 종류는 모듈을 불러올 때 정해지므로 DB_TYPE을 바꿔 가며 다시 불러온다.
// 실제 DB에서 결과가 원래 조건과 같은지는 test/db/menu-search.db-spec.ts가 본다.
describe('db-dialect 문자열 조건(#95)', () => {
  const originalDbType = process.env.DB_TYPE;

  const load = async (dbType: DbType) => {
    jest.resetModules();
    process.env.DB_TYPE = dbType;
    return import('./db-dialect');
  };

  afterAll(() => {
    if (originalDbType === undefined) delete process.env.DB_TYPE;
    else process.env.DB_TYPE = originalDbType;
    jest.resetModules();
  });

  describe('MySQL: 원래 조건·바인딩을 그대로 돌려준다', () => {
    let dialect: typeof import('./db-dialect');
    beforeAll(async () => {
      dialect = await load('mysql');
    });

    it.each(['%닭가슴살%', '%BBQ%', '%σας%'])(
      '부분 일치 %s',
      (pattern: string) => {
        expect(
          dialect.containsIgnoreCase('menu.name', 'keyword', pattern),
        ).toEqual(['menu.name LIKE :keyword', { keyword: pattern }]);
      },
    );

    it('접두·정확 일치와 IN', () => {
      expect(
        dialect.startsWithIgnoreCase('menu.name', 'prefix', 'BBQ(%'),
      ).toEqual(['menu.name LIKE :prefix', { prefix: 'BBQ(%' }]);
      expect(dialect.equalsIgnoreCase('menu.brand', 'brand', 'BBQ')).toEqual([
        'menu.brand = :brand',
        { brand: 'BBQ' },
      ]);
      expect(dialect.inIgnoreCase('menu.name', 'names', ['a', 'b'])).toEqual([
        'menu.name IN (:...names)',
        { names: ['a', 'b'] },
      ]);
    });

    it('고정 문구를 이스케이프하지 않는다', () => {
      expect(dialect.likeLiteral('(식약처_음식)')).toBe('(식약처_음식)');
    });

    it('묶을 때도 원래 컬럼을 쓴다', () => {
      expect(dialect.caseSensitiveText('menu.brand')).toBe('menu.brand');
    });
  });

  describe('PostgreSQL: 인덱스 식(IDX_menu_*)과 같은 식을 만든다', () => {
    let dialect: typeof import('./db-dialect');
    beforeAll(async () => {
      dialect = await load('postgres');
    });

    it.each([
      // 대소문자가 없는 글자만 → 소문자 변환이 없는 LIKE
      ['%닭가슴살%', 'CAST(menu.name AS text) LIKE :keyword'],
      ['%100%%', 'CAST(menu.name AS text) LIKE :keyword'],
      ['%フルーツ%', 'CAST(menu.name AS text) LIKE :keyword'],
      // ASCII 영문이 섞이면 ILIKE
      ['%BBQ%', 'CAST(menu.name AS text) ILIKE :keyword'],
      ['%k푸드%', 'CAST(menu.name AS text) ILIKE :keyword'],
      // ASCII가 아닌 대소문자 문자는 원래 citext 조건
      ['%σας%', 'menu.name LIKE :keyword'],
      ['%İst%', 'menu.name LIKE :keyword'],
      ['%Ａ%', 'menu.name LIKE :keyword'],
      ['%i̇%', 'menu.name LIKE :keyword'],
    ])('부분 일치 %s → %s', (pattern: string, condition: string) => {
      expect(
        dialect.containsIgnoreCase('menu.name', 'keyword', pattern),
      ).toEqual([condition, { keyword: pattern }]);
    });

    it('접두·정확 일치는 양쪽을 LOWER로 비교한다', () => {
      expect(
        dialect.startsWithIgnoreCase('menu.name', 'prefix', 'BBQ(%'),
      ).toEqual([
        'LOWER(CAST(menu.name AS text)) LIKE LOWER(CAST(:prefix AS text))',
        { prefix: 'BBQ(%' },
      ]);
      expect(dialect.equalsIgnoreCase('menu.brand', 'brand', 'BBQ')).toEqual([
        'LOWER(CAST(menu.brand AS text)) = LOWER(CAST(:brand AS text))',
        { brand: 'BBQ' },
      ]);
    });

    it('IN은 값마다 바인딩을 따로 만든다', () => {
      expect(dialect.inIgnoreCase('menu.name', 'names', ['a', 'B'])).toEqual([
        'LOWER(CAST(menu.name AS text)) IN (LOWER(CAST(:names0 AS text)), LOWER(CAST(:names1 AS text)))',
        { names0: 'a', names1: 'B' },
      ]);
    });

    it('고정 문구의 와일드카드와 역슬래시를 이스케이프한다', () => {
      expect(dialect.likeLiteral('(식약처_음식)')).toBe('(식약처\\_음식)');
      expect(dialect.likeLiteral('100%\\')).toBe('100\\%\\\\');
    });

    it('대소문자를 구분해 묶는 식은 text로 바꾼 컬럼이다', () => {
      expect(dialect.caseSensitiveText('menu.brand')).toBe(
        'CAST(menu.brand AS text)',
      );
    });
  });
});
