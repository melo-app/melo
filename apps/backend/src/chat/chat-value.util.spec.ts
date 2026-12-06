import { asNullableNumber } from './chat-value.util';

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
