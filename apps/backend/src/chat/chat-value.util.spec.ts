import {
  asNonEmptyString,
  asNullableNumber,
  escapeRegExp,
  firstDefined,
  inferDominantValue,
  mergeMenusById as mergeMenusByIdTyped,
  mergeTextValues,
} from './chat-value.util';

// 기대값은 #40 이동 전 ChatService 메서드로 먼저 통과시킨 값이다(첫 커밋 241785c).
// 같은 묶음의 mapWithConcurrency 테스트는 utils/concurrency.util.spec.ts에 있다.
const mergeMenusById = (...groups: any[][]) => mergeMenusByIdTyped(...groups);

// 기대값은 #23 이동 전 ChatService.asNullableNumber로 먼저 통과시킨 값이다
// (food-image-geometry.util.spec.ts의 첫 커밋에서 옮겨 옴).
describe('asNullableNumber', () => {
  it('parses numbers and numeric strings', () => {
    expect(asNullableNumber(12.5)).toBe(12.5);
    expect(asNullableNumber('1,234.5 kcal')).toBe(1234.5);
    expect(asNullableNumber('-3g')).toBe(-3);
  });

  it('returns null for empty, non-numeric and non-finite values', () => {
    expect(asNullableNumber('')).toBeNull();
    expect(asNullableNumber(null)).toBeNull();
    expect(asNullableNumber(undefined)).toBeNull();
    expect(asNullableNumber('없음')).toBeNull();
    expect(asNullableNumber(Number.NaN)).toBeNull();
    expect(asNullableNumber({})).toBeNull();
  });
});

describe('asNonEmptyString', () => {
  it('returns the trimmed string, or null for blank and non-string values', () => {
    expect(asNonEmptyString('  김밥 ')).toBe('김밥');
    expect(asNonEmptyString('   ')).toBeNull();
    expect(asNonEmptyString('')).toBeNull();
    expect(asNonEmptyString(1)).toBeNull();
    expect(asNonEmptyString(null)).toBeNull();
    expect(asNonEmptyString(undefined)).toBeNull();
  });
});

describe('firstDefined', () => {
  it('returns the first value that is neither undefined nor null', () => {
    expect(firstDefined(undefined, null, 0, 1)).toBe(0);
    expect(firstDefined(undefined, '', 1)).toBe('');
    expect(firstDefined(undefined, null)).toBeUndefined();
    expect(firstDefined()).toBeUndefined();
  });
});

describe('mergeMenusById', () => {
  it('keeps the first menu for each id, in first-seen order', () => {
    const merged = mergeMenusById(
      [
        { id: 1, name: 'a' },
        { id: 2, name: 'b' },
      ],
      [
        { id: 1, name: 'a2' },
        { id: 3, name: 'c' },
      ],
    );
    expect(merged).toEqual([
      { id: 1, name: 'a' },
      { id: 2, name: 'b' },
      { id: 3, name: 'c' },
    ]);
    expect(mergeMenusById()).toEqual([]);
  });
});

describe('mergeTextValues', () => {
  it('trims, drops blanks and removes case-insensitive duplicates keeping the first spelling', () => {
    expect(
      mergeTextValues(['  Apple ', 'banana'], ['apple', '', '  ', 'Cherry ']),
    ).toEqual(['Apple', 'banana', 'Cherry']);
    expect(mergeTextValues()).toEqual([]);
  });
});

describe('inferDominantValue', () => {
  it('returns the most frequent trimmed value', () => {
    expect(inferDominantValue(['a', 'b', 'b', ' a ', null, '', 'a'])).toBe('a');
  });

  it('keeps the first-seen value on a tie and returns null with no values', () => {
    expect(inferDominantValue(['x', 'y'])).toBe('x');
    expect(inferDominantValue([null, undefined, '  '])).toBeNull();
    expect(inferDominantValue([])).toBeNull();
  });
});

describe('escapeRegExp', () => {
  it('escapes regex special characters', () => {
    expect(escapeRegExp('a.b*c(1)')).toBe('a\\.b\\*c\\(1\\)');
    expect(new RegExp(escapeRegExp('1+1=[2]')).test('x1+1=[2]y')).toBe(true);
  });
});
