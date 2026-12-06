import type { MenuEntity } from '../home/entity/menu.entity';

// ChatService 여러 묶음이 함께 쓰는 값 정규화 순수 함수.
// 분리 지도(#23)의 "20 값 정규화 공용" 묶음(#40에서 모두 옮김). 같은 묶음의
// mapWithConcurrency는 본문이 같은 utils/concurrency.util.ts를 쓴다.

// Gemini 응답 등에서 받은 값을 숫자로 읽는다. 숫자 문자열은 쉼표를 빼고 첫 숫자만 쓴다
// (예: '1,234.5 kcal' → 1234.5). 빈 값·숫자가 없는 문자열·NaN·Infinity는 null.
export const asNullableNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/)?.[0])
        : NaN;

  return Number.isFinite(parsed) ? parsed : null;
};

// 앞뒤 공백을 뺀 문자열. 문자열이 아니거나 공백뿐이면 null.
export const asNonEmptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

// undefined·null이 아닌 첫 값('', 0, false는 그대로 돌려준다). 없으면 undefined.
export const firstDefined = (...values: unknown[]): unknown =>
  values.find((value) => value !== undefined && value !== null);

// 여러 메뉴 목록을 id 기준으로 합친다. 같은 id는 처음 나온 메뉴를 남기고 순서는 처음 나온 순서.
export const mergeMenusById = (...menuGroups: MenuEntity[][]): MenuEntity[] => {
  const menuMap = new Map<number, MenuEntity>();

  menuGroups.flat().forEach((menu) => {
    if (!menuMap.has(menu.id)) {
      menuMap.set(menu.id, menu);
    }
  });

  return Array.from(menuMap.values());
};

// 문자열 목록을 합친다. 앞뒤 공백을 빼고, 빈 값과 대소문자만 다른 중복은 버린다(처음 표기를 남김).
export const mergeTextValues = (...groups: string[][]): string[] => {
  const seen = new Set<string>();
  const merged: string[] = [];

  groups.flat().forEach((value) => {
    const normalized = value.trim();
    const key = normalized.toLowerCase();

    if (!normalized || seen.has(key)) {
      return;
    }

    seen.add(key);
    merged.push(normalized);
  });

  return merged;
};

// 가장 많이 나온 값(앞뒤 공백 제거 후). 동점이면 먼저 나온 값, 값이 없으면 null.
export const inferDominantValue = (
  values: Array<string | null | undefined>,
): string | null => {
  const counts = new Map<string, number>();

  values
    .filter(
      (value): value is string =>
        typeof value === 'string' && value.trim().length > 0,
    )
    .forEach((value) => {
      const normalized = value.trim();
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
    });

  const [bestMatch] = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  return bestMatch?.[0] ?? null;
};

// 정규식 특수문자를 escape한다(문자열을 그대로 찾는 RegExp를 만들 때).
export const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
