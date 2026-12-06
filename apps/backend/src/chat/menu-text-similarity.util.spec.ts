import { BadRequestException } from '@nestjs/common';
import { ChatService } from './chat.service';

// 1차: 옮기기 전 ChatService 메서드로 기대값을 고정한다(이동 후 같은 기대값으로 새 함수를 검사).
const legacy = Object.create(ChatService.prototype) as any;
const normalizeComparableText = (value: string) =>
  legacy.normalizeComparableText(value);
const normalizeMenuMatchText = (value: string) =>
  legacy.normalizeMenuMatchText(value);
const normalizeCompactText = (value: string) =>
  legacy.normalizeCompactText(value);
const calculateCharacterDiceScore = (left: string, right: string) =>
  legacy.calculateCharacterDiceScore(left, right);
const calculateMenuSimilarity = (input: string, menu: any) =>
  legacy.calculateMenuSimilarity(input, menu);
const findMostSimilarMenuWithScore = (input: string, menus: any[]) =>
  legacy.findMostSimilarMenuWithScore(input, menus);
const findMostSimilarMenu = (input: string, menus: any[]) =>
  legacy.findMostSimilarMenu(input, menus);
const findMostSimilarMenuAboveThreshold = (
  input: string,
  menus: any[],
  minSimilarity: number,
) => legacy.findMostSimilarMenuAboveThreshold(input, menus, minSimilarity);

describe('normalizeComparableText', () => {
  it('lowercases, unifies 계란/후라이 spelling and turns symbols into single spaces', () => {
    expect(normalizeComparableText('계란 후라이!!')).toBe('달걀 프라이');
    expect(normalizeComparableText('  Big-Mac   Set ')).toBe('big mac set');
    expect(normalizeComparableText('A_1(대)')).toBe('a_1 대');
    expect(normalizeComparableText('')).toBe('');
  });
});

describe('normalizeMenuMatchText / normalizeCompactText', () => {
  it('normalizes and removes every space', () => {
    expect(normalizeMenuMatchText('계란 후라이')).toBe('달걀프라이');
    expect(normalizeMenuMatchText('Big-Mac Set')).toBe('bigmacset');
    expect(normalizeCompactText('계란 후라이')).toBe('달걀프라이');
    expect(normalizeCompactText('Big-Mac Set')).toBe('bigmacset');
  });
});

describe('calculateCharacterDiceScore', () => {
  it('returns 0 when either side is empty', () => {
    expect(calculateCharacterDiceScore('', 'abc')).toBe(0);
    expect(calculateCharacterDiceScore('abc', '')).toBe(0);
  });

  it('compares single characters by equality', () => {
    expect(calculateCharacterDiceScore('a', 'a')).toBe(1);
    expect(calculateCharacterDiceScore('a', 'ab')).toBe(0);
  });

  it('uses bigram overlap: 2 * 교집합 / (왼쪽 bigram 수 + 오른쪽 bigram 수)', () => {
    expect(calculateCharacterDiceScore('abc', 'abc')).toBe(1);
    // ab,bc,cd vs ab,bc,ce → 2*2/(3+3)
    expect(calculateCharacterDiceScore('abcd', 'abce')).toBeCloseTo(4 / 6);
    // aa×2 vs aa×1 → 교집합 1 → 2*1/(2+1)
    expect(calculateCharacterDiceScore('aaa', 'aa')).toBeCloseTo(2 / 3);
  });
});

describe('calculateMenuSimilarity', () => {
  it('returns 0 for input that normalizes to empty', () => {
    expect(calculateMenuSimilarity('', { name: '김밥' })).toBe(0);
    expect(calculateMenuSimilarity('!!!', { name: '김밥' })).toBe(0);
  });

  it('returns 100 for the same name after normalization', () => {
    expect(calculateMenuSimilarity('김치찌개', { name: '김치찌개' })).toBe(100);
    expect(calculateMenuSimilarity('계란후라이', { name: '달걀 프라이' })).toBe(
      100,
    );
  });

  it('returns 82 when one name contains the other', () => {
    expect(calculateMenuSimilarity('불고기', { name: '불고기 버거' })).toBe(82);
    expect(
      calculateMenuSimilarity('불고기 버거 세트', { name: '불고기 버거' }),
    ).toBe(82);
  });

  it('returns 72 when only name+brand+category contains the input', () => {
    expect(
      calculateMenuSimilarity('맥도날드', { name: '빅맥', brand: '맥도날드' }),
    ).toBe(72);
  });

  it('otherwise takes max(token overlap * 60, dice * 72, searchable dice * 60)', () => {
    // 토큰 {치킨, 샐러드} 중 1개 겹침 → 30. 이름 dice 2*2/(4+6)=0.4 → 28.8. 30이 이긴다.
    expect(
      calculateMenuSimilarity('치킨 샐러드', {
        name: '닭가슴살 샐러드',
        brand: null,
        category: '샐러드',
      }),
    ).toBeCloseTo(30);
    // 토큰 겹침 0. 이름 dice 2*2/(3+3) → 0.667*72=48
    expect(
      calculateMenuSimilarity('된장찌게', { name: '된장찌개' }),
    ).toBeCloseTo(48);
  });
});

describe('findMostSimilarMenu*', () => {
  const menus = [
    { name: '김밥' },
    { name: '김치찌개' },
    { name: '불고기 버거' },
  ];

  it('findMostSimilarMenuWithScore returns the best menu with its score', () => {
    expect(findMostSimilarMenuWithScore('김치찌개', menus)).toEqual({
      menu: menus[1],
      similarity: 100,
    });
    expect(findMostSimilarMenuWithScore('김치찌개', [])).toBeNull();
  });

  it('keeps the earlier menu on a tie', () => {
    const tied = [{ name: '라면 정식' }, { name: '라면 세트' }];
    expect(findMostSimilarMenuWithScore('라면', tied)).toEqual({
      menu: tied[0],
      similarity: 82,
    });
  });

  it('findMostSimilarMenu returns the menu and throws on an empty list', () => {
    expect(findMostSimilarMenu('불고기', menus)).toBe(menus[2]);
    expect(() => findMostSimilarMenu('불고기', [])).toThrow(
      BadRequestException,
    );
    expect(() => findMostSimilarMenu('불고기', [])).toThrow(
      'No menus available for matching',
    );
  });

  it('findMostSimilarMenuAboveThreshold applies an inclusive minimum', () => {
    expect(findMostSimilarMenuAboveThreshold('불고기', menus, 82)).toBe(
      menus[2],
    );
    expect(findMostSimilarMenuAboveThreshold('불고기', menus, 83)).toBeNull();
    expect(findMostSimilarMenuAboveThreshold('불고기', [], 0)).toBeNull();
  });
});
