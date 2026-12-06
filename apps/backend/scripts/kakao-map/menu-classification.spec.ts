import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  buildClassificationPrompt,
  buildClassificationRecord,
  CLASSIFICATION_EVALUATION_CASES,
  ClassificationImportSummary,
  ClassificationRecord,
  collectBrandClassificationTargets,
  collectKakaoClassificationTargets,
  estimateClassificationRun,
  evaluationCaseTarget,
  finalizeClassification,
  parseClassificationRecord,
  parseClassificationResponse,
  summarizeClassificationEvaluation,
  toClassificationRow,
  toPromptItem,
} from './menu-classification';
import {
  forEachJsonLine,
  parseBrandMenuRows,
} from './menu-classification-input';

const categories = new Map<string, string | null>([
  ['p1', '음식점 > 한식 > 족발,보쌈'],
  ['p2', '음식점 > 한식 > 족발,보쌈'],
  ['p3', '음식점 > 한식'],
  ['c1', '음식점 > 간식 > 제과,베이커리'],
]);

describe('collectKakaoClassificationTargets', () => {
  it('groups by normalized name + portion + side and orders by store count', () => {
    const { targets, rowCount, emptyNameRowCount } =
      collectKakaoClassificationTargets(
        [
          { placeId: 'p1', name: '보쌈' },
          { placeId: 'p2', name: '보쌈' },
          { placeId: 'p3', name: '보쌈 ' },
          { placeId: 'p1', name: '보쌈(2인분)' },
          { placeId: 'p2', name: '보쌈 2인분' },
          { placeId: 'p2', name: '보쌈 2인분' },
          { placeId: 'c1', name: '보쌈' },
          { placeId: 'p3', name: '()' },
        ],
        categories,
      );

    expect(rowCount).toBe(8);
    expect(emptyNameRowCount).toBe(1);
    expect(
      targets.map((target) => [
        target.menuName,
        target.portion,
        target.side,
        target.storeCount,
        target.rowCount,
        target.sampleName,
        target.restaurantCategory,
      ]),
    ).toEqual([
      ['보쌈', 'regular', 'meal', 3, 3, '보쌈', '한식 > 족발,보쌈'],
      ['보쌈', 'multi', 'meal', 2, 3, '보쌈 2인분', '한식 > 족발,보쌈'],
      ['보쌈', 'regular', 'cafe', 1, 1, '보쌈', '간식 > 제과,베이커리'],
    ]);
    expect(new Set(targets.map((target) => target.key)).size).toBe(3);
  });
});

describe('brand menus', () => {
  const header = [
    '메뉴',
    '브랜드',
    '브랜드 카테고리',
    '메뉴 카테고리',
    '칼로리',
  ];

  it('reads the needed CSV columns and dedupes by brand + name + category', () => {
    const menus = parseBrandMenuRows([
      header,
      ['아메리카노', '스타 벅스', '카페', '커피', '10'],
      ['아메리카노', '스타 벅스', '카페', '커피', '15'],
      ['아메리카노', '스타 벅스', '카페', '디카페인', '10'],
      ['불고기버거', '롯데리아', '버거', '', '500'],
      ['', '롯데리아', '버거', '', '1'],
    ]);
    const targets = collectBrandClassificationTargets(menus);

    expect(targets).toHaveLength(3);
    expect(
      targets.map((target) => [
        target.brandKey,
        target.menuName,
        target.brandMenuCategory,
        target.side,
        target.rowCount,
      ]),
    ).toEqual([
      ['롯데리아', '불고기버거', null, 'meal', 1],
      ['스타벅스', '아메리카노', '디카페인', 'cafe', 1],
      ['스타벅스', '아메리카노', '커피', 'cafe', 2],
    ]);
    expect(targets.every((target) => target.scope === 'brand')).toBe(true);
  });

  it('uses the first non-empty brand category for every menu of the brand', () => {
    const targets = collectBrandClassificationTargets([
      {
        brand: '빽다방',
        brandCategory: null,
        menuName: '아메리카노',
        menuCategory: '커피',
      },
      {
        brand: '빽다방',
        brandCategory: '카페',
        menuName: '라떼',
        menuCategory: '커피',
      },
      {
        brand: '빽다방',
        brandCategory: '베이커리',
        menuName: '스콘',
        menuCategory: null,
      },
    ]);

    expect(
      targets.map((target) => [
        target.menuName,
        target.restaurantCategory,
        target.side,
      ]),
    ).toEqual([
      ['라떼', '카페', 'cafe'],
      ['스콘', '카페', 'cafe'],
      ['아메리카노', '카페', 'cafe'],
    ]);
  });

  it('fails clearly when a column is missing', () => {
    expect(() => parseBrandMenuRows([['메뉴', '브랜드']])).toThrow(
      '브랜드 카테고리, 메뉴 카테고리',
    );
  });
});

describe('buildClassificationPrompt', () => {
  it('sends menu attributes only and marks cafe-side restaurants', () => {
    const [brand] = collectBrandClassificationTargets([
      {
        brand: '스타벅스',
        brandCategory: '카페',
        menuName: '자바칩 프라푸치노',
        menuCategory: '블렌디드',
      },
    ]);
    const prompt = buildClassificationPrompt([
      toPromptItem(brand, '1'),
      toPromptItem(
        {
          sampleName: '제육덮밥',
          restaurantCategory: '한식',
          side: 'meal',
          brandMenuCategory: null,
          description: null,
        },
        '2',
      ),
    ]);
    const input = JSON.parse(prompt.slice(prompt.lastIndexOf('입력:\n') + 4));

    expect(input).toEqual([
      {
        id: '1',
        name: '자바칩 프라푸치노',
        restaurantCategory: '카페',
        cafe: true,
        menuCategory: '블렌디드',
      },
      { id: '2', name: '제육덮밥', restaurantCategory: '한식' },
    ]);
    // 점수표(제안서 9장)와 분류 목록(3장)이 들어간다. 영양성분 숫자는 넣지 않는다.
    expect(prompt).toContain('술집 안주도 식사');
    expect(prompt).toContain('닭가슴살 스테이크');
    expect(prompt).toContain('휘핑 프라푸치노');
    expect(prompt).not.toMatch(/kcal|칼로리\s*\d/);
  });
});

describe('parse and finalize', () => {
  const ids = ['1', '2', '3', '4', '5', '6'];
  const parsed = parseClassificationResponse(
    [
      {
        id: '1',
        class: '식사',
        type: '포케',
        basis: 'explicit',
        protein: 4,
        balance: 5,
        lightness: 5,
      },
      {
        id: '2',
        class: '음료',
        type: '프로틴쉐이크',
        basis: 'explicit',
        protein: 5,
        balance: 2,
        lightness: 4,
      },
      {
        id: '3',
        class: '비음식',
        type: null,
        basis: 'explicit',
        protein: 1,
        balance: 1,
        lightness: 1,
      },
      {
        id: '4',
        class: '식사',
        type: 'null',
        basis: 'unknown',
        protein: 5,
        balance: 'x',
        lightness: null,
      },
      {
        id: '5',
        class: '음식',
        basis: 'explicit',
        protein: 3,
        balance: 3,
        lightness: 3,
      },
      {
        id: '6',
        class: 'meal',
        basis: 'typical',
        protein: 3,
        balance: 6,
        lightness: 3,
      },
      { id: '1', class: '음료' },
      { id: '99', class: '식사' },
      'garbage',
    ],
    ids,
  );

  it('reads labels or codes and keeps only wanted ids', () => {
    expect([...parsed.keys()]).toEqual(ids);
    expect(parsed.get('1')).toEqual({
      menuClass: 'meal',
      menuType: '포케',
      basis: 'explicit',
      scores: { protein: 4, balance: 5, lightness: 5 },
    });
    expect(parsed.get('4').menuType).toBeNull();
    expect(parsed.get('5').menuClass).toBeNull();
    expect(parsed.get('6').scores.balance).toBeNull();
  });

  it('applies explicit scores as-is', () => {
    expect(finalizeClassification(parsed.get('1'), 'meal')).toMatchObject({
      complete: true,
      lowConfidence: false,
      tagRule: null,
      scores: { protein: 4, balance: 5, lightness: 5 },
    });
  });

  it('fixes protein·balance to 1 for cafe-side drinks only (protein drinks too)', () => {
    expect(finalizeClassification(parsed.get('2'), 'cafe')).toMatchObject({
      complete: true,
      tagRule: 'cafe_drink',
      scores: { protein: 1, balance: 1, lightness: 4 },
    });
    expect(finalizeClassification(parsed.get('2'), 'meal')).toMatchObject({
      tagRule: null,
      scores: { protein: 5, balance: 2, lightness: 4 },
    });
  });

  it('does not tag non-food items', () => {
    expect(finalizeClassification(parsed.get('3'), 'meal')).toMatchObject({
      complete: true,
      menuClass: 'non_food',
      basis: null,
      lowConfidence: null,
      scores: { protein: null, balance: null, lightness: null },
    });
  });

  it('gives 3 points + low confidence when the type is unknown', () => {
    expect(finalizeClassification(parsed.get('4'), 'meal')).toMatchObject({
      complete: true,
      lowConfidence: true,
      tagRule: 'unknown_type',
      scores: { protein: 3, balance: 3, lightness: 3 },
    });
  });

  it('marks invalid class or missing scores as incomplete', () => {
    expect(finalizeClassification(parsed.get('5'), 'meal').complete).toBe(
      false,
    );
    const missingScore = finalizeClassification(parsed.get('6'), 'meal');
    expect(missingScore).toMatchObject({
      complete: false,
      menuClass: 'meal',
      scores: { protein: null, balance: null, lightness: null },
    });
    expect(finalizeClassification(undefined, 'meal').complete).toBe(false);
  });
});

function sampleRecord(
  overrides: Partial<ClassificationRecord> = {},
): ClassificationRecord {
  const [target] = collectKakaoClassificationTargets(
    [{ placeId: 'p3', name: '제육덮밥' }],
    categories,
  ).targets;
  return {
    ...buildClassificationRecord(
      target,
      finalizeClassification(
        {
          menuClass: 'meal',
          menuType: '덮밥',
          basis: 'typical',
          scores: { protein: 4, balance: 4, lightness: 3 },
        },
        target.side,
      ),
      {
        model: 'gemini-2.5-flash-lite',
        inputTokens: 70,
        outputTokens: 40,
        error: null,
        now: new Date('2026-11-29T00:00:00Z'),
      },
    ),
    ...overrides,
  };
}

describe('classification records', () => {
  it('round-trips a record and maps it to a DB row', () => {
    const record = sampleRecord();
    expect(
      parseClassificationRecord(JSON.parse(JSON.stringify(record))),
    ).toEqual(record);
    expect(toClassificationRow(record)).toMatchObject({
      menuKey: record.menuKey,
      scope: 'kakao',
      menuName: '제육덮밥',
      restaurantSide: 'meal',
      status: 'ok',
      menuClass: 'meal',
      proteinScore: 4,
      lowConfidence: true,
      promptVersion: 'restaurant-menu-class-v1',
      classifiedAt: new Date('2026-11-29T00:00:00Z'),
    });
  });

  it('rejects broken or inconsistent lines', () => {
    expect(parseClassificationRecord(null)).toBeNull();
    // 키가 키 필드와 맞지 않음(정규화 규칙이 바뀐 파일 등)
    expect(
      parseClassificationRecord(sampleRecord({ menuName: '김치찌개' })),
    ).toBeNull();
    expect(
      parseClassificationRecord(sampleRecord({ proteinScore: 6 })),
    ).toBeNull();
    expect(
      parseClassificationRecord(sampleRecord({ menuClass: 'food' as never })),
    ).toBeNull();
    // ok인데 태그가 빠짐
    expect(
      parseClassificationRecord(sampleRecord({ balanceScore: null })),
    ).toBeNull();
    // failed인데 태그가 있음
    expect(
      parseClassificationRecord(sampleRecord({ status: 'failed' })),
    ).toBeNull();
    expect(
      parseClassificationRecord(
        sampleRecord({
          status: 'failed',
          proteinScore: null,
          balanceScore: null,
          lightnessScore: null,
        }),
      ),
    ).not.toBeNull();
  });

  it('summarizes an import plan where later ok wins and failed never overrides ok', () => {
    const ok = sampleRecord();
    const failed = sampleRecord({
      status: 'failed',
      proteinScore: null,
      balanceScore: null,
      lightnessScore: null,
      error: 'timeout',
    });
    const other = sampleRecord({
      status: 'failed',
      menuName: '김치찌개',
      proteinScore: null,
      balanceScore: null,
      lightnessScore: null,
    });
    const [kimchi] = collectKakaoClassificationTargets(
      [{ placeId: 'p3', name: '김치찌개' }],
      categories,
    ).targets;
    other.menuKey = kimchi.key;

    const summary = new ClassificationImportSummary();
    [failed, ok, failed, other, { broken: true }].forEach((line) =>
      summary.add(line),
    );

    expect(summary.toJSON()).toMatchObject({
      lineCount: 5,
      invalidLineCount: 1,
      okLineCount: 1,
      failedLineCount: 3,
      keyCount: 2,
      failedOnlyKeyCount: 1,
      byClass: { meal: 2 },
      lowConfidenceCount: 1,
    });
  });
});

describe('estimateClassificationRun', () => {
  it('counts requests per batch and tokens from prompt length', () => {
    const { targets } = collectKakaoClassificationTargets(
      Array.from({ length: 45 }, (_, index) => ({
        placeId: 'p3',
        name: `메뉴${index}`,
      })),
      categories,
    );
    const estimate = estimateClassificationRun(targets, {
      batchSize: 20,
      concurrency: 5,
      rpm: 300,
      prices: { input: 0.1, output: 0.4 },
    });

    expect(estimate).toMatchObject({
      menuCount: 45,
      requestCount: 3,
      outputTokens: 45 * 45,
    });
    expect(estimate.inputTokens).toBeGreaterThan(3 * 1000);
  });
});

describe('evaluation', () => {
  it('turns each proposal example into a distinct target', () => {
    const keys = CLASSIFICATION_EVALUATION_CASES.map(
      (testCase) => evaluationCaseTarget(testCase).key,
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(
      evaluationCaseTarget(CLASSIFICATION_EVALUATION_CASES[0]),
    ).toMatchObject({
      sampleName: '닭가슴살 스테이크',
      restaurantCategory: '양식 > 스테이크,립',
    });
  });

  it('measures class accuracy, exact and ±1 tag agreement and unknown handling', () => {
    const cases = [
      {
        name: '연어 포케',
        restaurantCategory: '샐러드',
        side: 'meal' as const,
        classes: ['meal' as const],
        scores: { protein: 4, balance: 5 },
      },
      {
        name: '오늘의 메뉴',
        restaurantCategory: '한식',
        side: 'meal' as const,
        classes: ['meal' as const],
        expectUnknown: true,
      },
      {
        name: '콜키지',
        restaurantCategory: '양식',
        side: 'meal' as const,
        classes: ['non_food' as const],
      },
    ];
    const record = (overrides: Partial<ClassificationRecord>) =>
      sampleRecord(overrides);
    const summary = summarizeClassificationEvaluation([
      {
        testCase: cases[0],
        record: record({ proteinScore: 4, balanceScore: 4 }),
      },
      { testCase: cases[1], record: record({ tagBasis: 'unknown' }) },
      { testCase: cases[2], record: record({}) },
    ]);

    expect(summary).toMatchObject({
      count: 3,
      failedCount: 0,
      classAccuracy: 0.6667,
      byTag: {
        protein: { evaluated: 1, exact: 1, withinOne: 1 },
        balance: { evaluated: 1, exact: 0, withinOne: 1 },
        lightness: { evaluated: 0, exact: null, withinOne: null },
      },
      unknownCases: { evaluated: 1, matched: 1 },
    });
    expect(summary.mismatches.map((row) => row.name)).toEqual([
      '연어 포케',
      '콜키지',
    ]);
  });
});

describe('forEachJsonLine', () => {
  it('streams lines and passes undefined for a broken last line', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'menu-class-'));
    try {
      const path = join(dir, 'a.jsonl');
      writeFileSync(path, '{"a":1}\n\n{"a":2}\n{"a":', 'utf8');
      const values: unknown[] = [];
      await forEachJsonLine(path, (value) => {
        values.push(value);
      });
      expect(values).toEqual([{ a: 1 }, { a: 2 }, undefined]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
