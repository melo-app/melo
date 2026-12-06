import { BadRequestException } from '@nestjs/common';
import type { MenuEntity } from '../home/entity/menu.entity';

// ChatService 여러 묶음이 함께 쓰는 메뉴명 텍스트 유사도 순수 함수.
// 분리 지도(#23)의 "12 텍스트 유사도" 묶음. utils/food-image-recognition.util.ts에도
// 비슷한 dice 함수가 있지만 점수 기준이 달라질 수 있어 합치지 않는다(#23 분리 지도).

// 이름 유사도 계산에 필요한 필드. MenuEntity와 FoodImageMenuCandidate 모두 만족한다.
export type SimilarityMenu = {
  name: string;
  brand?: string | null;
  category?: string | null;
};

// 소문자로 바꾸고 표기(계란→달걀, 후라이→프라이)를 맞춘 뒤 글자·숫자·한글 외 문자를 공백 하나로 바꾼다.
export const normalizeComparableText = (value: string): string =>
  value
    .toLowerCase()
    .replace(/계란/g, '달걀')
    .replace(/후라이/g, '프라이')
    .replace(/[^\w가-힣\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// normalizeComparableText 뒤 공백을 모두 지운다. normalizeCompactText와 본문이 같다(이동 전부터 두 이름).
export const normalizeMenuMatchText = (value: string): string =>
  normalizeComparableText(value).replace(/\s+/g, '');

export const normalizeCompactText = (value: string): string =>
  normalizeComparableText(value).replace(/\s+/g, '');

// 두 글자씩 끊은 bigram의 Dice 계수(2 * 교집합 / 두 bigram 수의 합). 한 글자짜리는 같으면 1.
export const calculateCharacterDiceScore = (
  left: string,
  right: string,
): number => {
  if (left.length === 0 || right.length === 0) {
    return 0;
  }

  if (left.length === 1 || right.length === 1) {
    return left === right ? 1 : 0;
  }

  const leftBigrams = toBigramCounts(left);
  const rightBigrams = toBigramCounts(right);
  let intersection = 0;

  leftBigrams.forEach((count, bigram) => {
    intersection += Math.min(count, rightBigrams.get(bigram) ?? 0);
  });

  return (2 * intersection) / (left.length - 1 + right.length - 1);
};

const toBigramCounts = (value: string): Map<string, number> => {
  const counts = new Map<string, number>();

  for (let index = 0; index < value.length - 1; index += 1) {
    const bigram = value.slice(index, index + 2);
    counts.set(bigram, (counts.get(bigram) ?? 0) + 1);
  }

  return counts;
};

// 입력 메뉴명과 메뉴의 유사도(0~100). 같은 이름 100, 한쪽이 다른 쪽을 포함 82,
// 이름+브랜드+카테고리가 입력을 포함 72, 나머지는 토큰 겹침·bigram dice 점수 중 큰 값.
export const calculateMenuSimilarity = (
  inputMenuName: string,
  menu: SimilarityMenu,
): number => {
  const input = normalizeComparableText(inputMenuName);
  const menuName = normalizeComparableText(menu.name);
  const searchable = normalizeComparableText(
    `${menu.name} ${menu.brand ?? ''} ${menu.category ?? ''}`,
  );
  const compactInput = normalizeMenuMatchText(inputMenuName);
  const compactMenuName = normalizeMenuMatchText(menu.name);
  const compactSearchable = normalizeMenuMatchText(
    `${menu.name} ${menu.brand ?? ''} ${menu.category ?? ''}`,
  );

  if (!input) {
    return 0;
  }

  if (menuName === input || compactMenuName === compactInput) {
    return 100;
  }

  if (
    menuName.includes(input) ||
    input.includes(menuName) ||
    compactMenuName.includes(compactInput) ||
    compactInput.includes(compactMenuName)
  ) {
    return 82;
  }

  if (searchable.includes(input) || compactSearchable.includes(compactInput)) {
    return 72;
  }

  const inputTokens = new Set(input.split(/\s+/).filter(Boolean));
  const menuTokens = new Set(searchable.split(/\s+/).filter(Boolean));
  const overlapCount = Array.from(inputTokens).filter((token) =>
    menuTokens.has(token),
  ).length;
  const tokenScore =
    inputTokens.size > 0 ? (overlapCount / inputTokens.size) * 60 : 0;
  const characterScore = Math.max(
    calculateCharacterDiceScore(compactInput, compactMenuName) * 72,
    calculateCharacterDiceScore(compactInput, compactSearchable) * 60,
  );

  return Math.max(tokenScore, characterScore);
};

// 가장 비슷한 메뉴와 점수. 동점이면 앞의 메뉴(정렬이 안정적). 메뉴가 없으면 null.
export const findMostSimilarMenuWithScore = <T extends SimilarityMenu>(
  inputMenuName: string,
  menus: T[],
): { menu: T; similarity: number } | null => {
  if (menus.length === 0) {
    return null;
  }

  return menus
    .map((menu) => ({
      menu,
      similarity: calculateMenuSimilarity(inputMenuName, menu),
    }))
    .sort((a, b) => b.similarity - a.similarity)[0];
};

// 메뉴가 없으면 400(BadRequestException)을 던진다.
export const findMostSimilarMenu = <T extends SimilarityMenu>(
  inputMenuName: string,
  menus: T[],
): T => {
  const bestMatch = findMostSimilarMenuWithScore(inputMenuName, menus);

  if (!bestMatch) {
    throw new BadRequestException('No menus available for matching');
  }

  return bestMatch.menu;
};

// 가장 비슷한 메뉴의 점수가 minSimilarity 이상일 때만 돌려준다.
export const findMostSimilarMenuAboveThreshold = (
  inputMenuName: string,
  menus: MenuEntity[],
  minSimilarity: number,
): MenuEntity | null => {
  const bestMatch = findMostSimilarMenuWithScore(inputMenuName, menus);

  return bestMatch && bestMatch.similarity >= minSimilarity
    ? bestMatch.menu
    : null;
};
