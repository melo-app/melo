// 식당 메뉴 분류·AI 태그(3hyeonS/menu-ranker#52)의 조회 키. 적재 스크립트와 순위 계산(3hyeonS/menu-ranker#53)이 같은 함수로 키를 만들어야 이어진다.
// 규칙을 바꾸면 이미 적재한 분류·태그와 메뉴의 연결이 달라지므로, 바꿀 때는 분류를 다시 돌리고 적재한다.
//
// - 개인 식당(카카오 지점 메뉴): 3hyeonS/menu-ranker#41 정규화 메뉴명 + 양 표기 등급 + 식당 쪽(3hyeonS/menu-ranker#52 결정 1·2)
// - 브랜드 메뉴(restaurant_menu): restaurant.normalized_name + 메뉴명 + 메뉴 카테고리(3hyeonS/menu-ranker#52 결정 4)
import { createHash } from 'crypto';
import { normalizeBranchMenuName } from './branch-menu-name.util';

/** 메뉴 이름에 드러난 양. 3hyeonS/menu-ranker#41 정규화가 지우는 크기·인분 표기를 따로 남긴다. */
export type MenuPortion = 'regular' | 'large' | 'multi';
/** 제안서 3장: 카페 쪽(음료·디저트·빵·식사 모두 BEST 대상) / 식사 쪽(식사만). */
export type RestaurantSide = 'cafe' | 'meal';
export type MenuClassificationScope = 'kakao' | 'brand';

export const MENU_PORTIONS: readonly MenuPortion[] = [
  'regular',
  'large',
  'multi',
];
export const RESTAURANT_SIDES: readonly RestaurantSide[] = ['cafe', 'meal'];

// 한글도 단어 문자로 본다(branch-menu-name.util과 같은 방식).
const WORD_CHAR = '[\\p{L}\\p{N}_]';
const NOT_AFTER_WORD = `(?<!${WORD_CHAR})`;
const NOT_BEFORE_WORD = `(?!${WORD_CHAR})`;

// 다인분: 2인 이상(2인분·3인·2인세트·2인이상·2~3인), 패밀리, 파티(팩).
// 숫자 앞이 숫자·`~`·`-`·`.`이면 범위·소수의 뒷부분이라 보지 않는다(`1~2인`은 다인분이 아님).
const MULTI_PORTION_PATTERN = new RegExp(
  [
    `(?<![\\p{N}.~-]\\s*)(?:[2-9]|[1-9]\\d)\\s*(?:인분|인용|인)(?:\\s*(?:이상|세트|set))?${NOT_BEFORE_WORD}`,
    `[2-9]\\s*[~-]\\s*\\d+\\s*인`,
    '패밀리',
    'family',
    '파티',
    'party',
  ].join('|'),
  'iu',
);
// 큰 양: 단독 대·특·특대·대자·大·L·XL, 라지·점보·곱빼기(곱배기)·대용량. 소·중·S·M·R은 보통으로 본다.
// 3hyeonS/menu-ranker#41 정규화가 괄호 안 표기((특대)·(대자)·(XL) 등)를 지우므로 여기서 빠짐없이 잡아야 키가 나뉜다.
// `L.A갈비`처럼 점이 이어지는 L은 크기 표기가 아니다.
const LARGE_PORTION_PATTERN = new RegExp(
  [
    `${NOT_AFTER_WORD}(?:특대|대자|대|특|大|xl|l(?![.&]))${NOT_BEFORE_WORD}`,
    '라지',
    'large',
    '점보',
    'jumbo',
    '곱빼기',
    '곱배기',
    '대용량',
  ].join('|'),
  'iu',
);

/** 메뉴 원문에서 양 표기 등급을 고른다. 다인분이 큰 양보다 우선이다. */
export function menuPortionOf(menuName: string): MenuPortion {
  const name = menuName ?? '';
  if (MULTI_PORTION_PATTERN.test(name)) return 'multi';
  if (LARGE_PORTION_PATTERN.test(name)) return 'large';
  return 'regular';
}

// 카카오 category_name('음식점 > 간식 > 제과,베이커리' 형식) 중 카페 쪽(제안서 3장, 11-29 확정).
const CAFE_SIDE_KAKAO_CATEGORY_PATTERN =
  /^(?:음식점\s*>\s*)?(?:카페(?:\s*>|$)|간식\s*>\s*(?:제과,베이커리|떡,한과|아이스크림|도넛|초콜릿)(?:\s*>|$)|식품판매\s*>\s*아이스크림판매(?:\s*>|$))/;
// 브랜드 카테고리 중 카페 쪽(도넛·와플·프레즐 브랜드도 이 두 카테고리로 수집돼 있다).
const CAFE_SIDE_BRAND_CATEGORIES = new Set(['카페', '베이커리']);

export function restaurantSideOfKakaoCategory(
  category: string | null | undefined,
): RestaurantSide {
  return CAFE_SIDE_KAKAO_CATEGORY_PATTERN.test((category ?? '').trim())
    ? 'cafe'
    : 'meal';
}

export function restaurantSideOfBrandCategory(
  category: string | null | undefined,
): RestaurantSide {
  return CAFE_SIDE_BRAND_CATEGORIES.has((category ?? '').trim())
    ? 'cafe'
    : 'meal';
}

/** import-restaurant-menus의 브랜드 정규화와 같다(restaurant.normalized_name). */
export function normalizeBrandName(brand: string): string {
  return (brand ?? '').trim().toLowerCase().replace(/\s+/g, '');
}

function sha256(parts: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export interface KakaoMenuClassificationKeyParts {
  normalizedName: string;
  portion: MenuPortion;
  side: RestaurantSide;
}

export function kakaoMenuClassificationKeyParts(
  menuName: string,
  kakaoCategory: string | null | undefined,
): KakaoMenuClassificationKeyParts {
  return {
    normalizedName: normalizeBranchMenuName(menuName),
    portion: menuPortionOf(menuName),
    side: restaurantSideOfKakaoCategory(kakaoCategory),
  };
}

export function kakaoMenuClassificationKey(
  parts: KakaoMenuClassificationKeyParts,
): string {
  return sha256(['kakao', parts.normalizedName, parts.portion, parts.side]);
}

export interface BrandMenuClassificationKeyParts {
  /** restaurant.normalized_name */
  brandKey: string;
  /** restaurant_menu.name 원문(trim) */
  menuName: string;
  /** restaurant_menu.menu_category(없으면 null) */
  menuCategory: string | null;
}

export function brandMenuClassificationKey(
  parts: BrandMenuClassificationKeyParts,
): string {
  return sha256([
    'brand',
    parts.brandKey,
    (parts.menuName ?? '').trim(),
    (parts.menuCategory ?? '').trim() || null,
  ]);
}
