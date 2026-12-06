// 식당 메뉴 분류·AI 태그(3hyeonS/menu-ranker#52)의 순수 로직: 대상 집계(개인 식당·브랜드), 프롬프트, 응답 검증, 규칙 적용,
// 결과 레코드(JSONL), 토큰·비용 추정, 평가 지표. DB·파일·네트워크 접근은 없다(CLI가 맡는다).
// 기준: 백엔드 제안서(2026-11-29 확정) 2·3·9장, 이슈 3hyeonS/menu-ranker#52 `## 결정` 댓글.
import {
  MENU_CLASSES,
  MENU_TAG_BASES,
  MenuClass,
  MenuClassificationStatus,
  MenuTagBasis,
  MenuTagRule,
} from '../../src/restaurant/entity/restaurant-menu-classification.entity';
import {
  brandMenuClassificationKey,
  kakaoMenuClassificationKey,
  kakaoMenuClassificationKeyParts,
  MENU_PORTIONS,
  MenuClassificationScope,
  MenuPortion,
  menuPortionOf,
  normalizeBrandName,
  RESTAURANT_SIDES,
  RestaurantSide,
  restaurantSideOfBrandCategory,
} from '../../src/utils/menu-classification-key.util';
import { BRANCH_MENU_NAME_MAX_LENGTH } from '../../src/utils/branch-menu-name.util';
import {
  BranchMenuRow,
  costUsd,
  INPUT_TOKENS_PER_CHAR,
  shortKakaoCategory,
  TokenPrices,
} from './kakao-menu-nutrition';

export const CLASSIFICATION_PROMPT_VERSION = 'restaurant-menu-class-v1';
export const DEFAULT_CLASSIFICATION_MODEL = 'gemini-2.5-flash-lite';
export const DEFAULT_CLASSIFICATION_BATCH_SIZE = 20;
// 출력 예: {"id":"12","class":"식사","type":"제육덮밥","basis":"explicit","protein":4,"balance":5,"lightness":3}
// 한글 포함 약 45토큰으로 잡은 추정치다. 시범 평가의 실제 토큰으로 다시 계산한다.
export const CLASSIFICATION_OUTPUT_TOKENS_PER_MENU = 45;
// 20개 묶음 한 번의 평균 응답 시간 가정(추정치, 시범 평가로 확인).
export const CLASSIFICATION_BATCH_LATENCY_SECONDS = 3;

/** 저장 코드 ↔ 프롬프트 이름(제안서 2·3장). */
export const MENU_CLASS_LABELS: Record<MenuClass, string> = {
  meal: '식사',
  drink: '음료',
  alcohol: '주류',
  dessert: '디저트',
  bread: '빵',
  side: '사이드',
  option: '옵션',
  sauce: '소스',
  multi_serving: '다인분',
  kids: '키즈',
  set: '세트',
  non_food: '비음식',
};
const MENU_CLASS_BY_LABEL = new Map<string, MenuClass>(
  MENU_CLASSES.flatMap((code) => [
    [MENU_CLASS_LABELS[code], code],
    [code, code],
  ]),
);

export const TAG_KEYS = ['protein', 'balance', 'lightness'] as const;
export type TagKey = (typeof TAG_KEYS)[number];
export type TagScores = Record<TagKey, number | null>;

const MENU_TYPE_MAX_LENGTH = 50;
const ERROR_MAX_LENGTH = 500;
const CATEGORY_MAX_LENGTH = 255;

// ---------------------------------------------------------------------------
// 대상 집계

export interface ClassificationTarget {
  /** menu_key(sha256) */
  key: string;
  scope: MenuClassificationScope;
  /** kakao: 3hyeonS/menu-ranker#41 정규화 메뉴명, brand: 메뉴명 원문 */
  menuName: string;
  portion: MenuPortion;
  side: RestaurantSide;
  brandKey: string | null;
  brandMenuCategory: string | null;
  /** 프롬프트에 넣는 원문 메뉴명 */
  sampleName: string;
  /** 프롬프트에 넣는 식당 카테고리(kakao: '음식점 > ' 뗀 값, brand: 브랜드 카테고리) */
  restaurantCategory: string | null;
  /** 메뉴 설명. 지금 수집 데이터(카카오·브랜드)에는 없어서 null이다. */
  description: string | null;
  /** kakao: 이 키의 메뉴가 있는 매장 수, brand: 1 */
  storeCount: number;
  rowCount: number;
}

function topEntry(counts: ReadonlyMap<string, number>): string | null {
  let best: string | null = null;
  let bestCount = -1;
  for (const [value, count] of counts) {
    if (count > bestCount || (count === bestCount && value < (best ?? ''))) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function compareTargets(
  left: ClassificationTarget,
  right: ClassificationTarget,
): number {
  return (
    right.storeCount - left.storeCount ||
    right.rowCount - left.rowCount ||
    (left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
  );
}

/**
 * 개인 식당 지점 메뉴 행을 (3hyeonS/menu-ranker#41 정규화 이름, 양 표기 등급, 식당 쪽)으로 묶어 매장 수 내림차순으로 정렬한다.
 * 정규화 결과가 빈 이름은 뺀다. 대표 원문·카테고리는 그 키에서 가장 많이 쓰인 값이다(동률이면 사전순).
 */
export function collectKakaoClassificationTargets(
  rows: Iterable<BranchMenuRow>,
  categoryByPlaceId: ReadonlyMap<string, string | null>,
): {
  targets: ClassificationTarget[];
  rowCount: number;
  emptyNameRowCount: number;
} {
  const groups = new Map<
    string,
    {
      parts: ReturnType<typeof kakaoMenuClassificationKeyParts>;
      places: Set<string>;
      rowCount: number;
      names: Map<string, number>;
      categories: Map<string, number>;
    }
  >();
  let rowCount = 0;
  let emptyNameRowCount = 0;
  for (const row of rows) {
    rowCount += 1;
    const kakaoCategory = categoryByPlaceId.get(row.placeId) ?? null;
    const parts = kakaoMenuClassificationKeyParts(row.name, kakaoCategory);
    if (!parts.normalizedName) {
      emptyNameRowCount += 1;
      continue;
    }
    const key = kakaoMenuClassificationKey(parts);
    let group = groups.get(key);
    if (!group) {
      group = {
        parts,
        places: new Set(),
        rowCount: 0,
        names: new Map(),
        categories: new Map(),
      };
      groups.set(key, group);
    }
    group.rowCount += 1;
    const name = row.name.trim();
    group.names.set(name, (group.names.get(name) ?? 0) + 1);
    if (!group.places.has(row.placeId)) {
      group.places.add(row.placeId);
      const category = shortKakaoCategory(kakaoCategory);
      if (category) {
        group.categories.set(
          category,
          (group.categories.get(category) ?? 0) + 1,
        );
      }
    }
  }

  const targets = [...groups.entries()].map(
    ([key, group]): ClassificationTarget => ({
      key,
      scope: 'kakao',
      menuName: group.parts.normalizedName,
      portion: group.parts.portion,
      side: group.parts.side,
      brandKey: null,
      brandMenuCategory: null,
      sampleName: topEntry(group.names) ?? group.parts.normalizedName,
      restaurantCategory: topEntry(group.categories),
      description: null,
      storeCount: group.places.size,
      rowCount: group.rowCount,
    }),
  );
  targets.sort(compareTargets);
  return { targets, rowCount, emptyNameRowCount };
}

export interface BrandMenuInput {
  /** 브랜드 표시 이름(restaurant.name) */
  brand: string;
  /** restaurant.normalized_name. 없으면 brand로 계산한다. */
  brandKey?: string | null;
  brandCategory: string | null;
  menuName: string;
  menuCategory: string | null;
}

/**
 * 브랜드 메뉴를 (브랜드, 메뉴명, 메뉴 카테고리) 키로 중복 제거한다. 브랜드·메뉴명 순으로 정렬한다.
 * 브랜드 카테고리(식당 쪽 판단)는 restaurant:import처럼 브랜드마다 처음 나온 비어 있지 않은 값을 모든 메뉴에 쓴다.
 * 브랜드 키에는 식당 쪽이 없으므로, 행마다 다르게 정하면 3hyeonS/menu-ranker#53이 DB의 restaurant.category와 다른 쪽으로 볼 수 있다.
 */
export function collectBrandClassificationTargets(
  menus: Iterable<BrandMenuInput>,
): ClassificationTarget[] {
  const brandKeyOf = (menu: BrandMenuInput) =>
    (menu.brandKey ?? '').trim() || normalizeBrandName(menu.brand);
  const rows = [...menus];
  const categoryByBrand = new Map<string, string>();
  for (const menu of rows) {
    const category = (menu.brandCategory ?? '').trim();
    const brandKey = brandKeyOf(menu);
    if (category && brandKey && !categoryByBrand.has(brandKey)) {
      categoryByBrand.set(brandKey, category);
    }
  }
  const targets = new Map<string, ClassificationTarget>();
  for (const menu of rows) {
    const menuName = (menu.menuName ?? '').trim();
    const brandKey = brandKeyOf(menu);
    if (!menuName || !brandKey) continue;
    const menuCategory = (menu.menuCategory ?? '').trim() || null;
    const key = brandMenuClassificationKey({
      brandKey,
      menuName,
      menuCategory,
    });
    const existing = targets.get(key);
    if (existing) {
      existing.rowCount += 1;
      continue;
    }
    const brandCategory = categoryByBrand.get(brandKey) ?? null;
    targets.set(key, {
      key,
      scope: 'brand',
      menuName,
      portion: menuPortionOf(menuName),
      side: restaurantSideOfBrandCategory(brandCategory),
      brandKey,
      brandMenuCategory: menuCategory,
      sampleName: menuName,
      restaurantCategory: brandCategory,
      description: null,
      storeCount: 1,
      rowCount: 1,
    });
  }
  const text = (left: string | null, right: string | null) =>
    (left ?? '') < (right ?? '') ? -1 : (left ?? '') > (right ?? '') ? 1 : 0;
  return [...targets.values()].sort(
    (left, right) =>
      text(left.brandKey, right.brandKey) ||
      text(left.menuName, right.menuName) ||
      text(left.brandMenuCategory, right.brandMenuCategory),
  );
}

// ---------------------------------------------------------------------------
// 프롬프트

export interface ClassificationPromptItem {
  /** 묶음 안의 순번("1".."20"). 내부 키를 외부로 보내지 않는다. */
  id: string;
  name: string;
  restaurantCategory: string | null;
  side: RestaurantSide;
  menuCategory: string | null;
  description: string | null;
}

export function toPromptItem(
  target: Pick<
    ClassificationTarget,
    | 'sampleName'
    | 'restaurantCategory'
    | 'side'
    | 'brandMenuCategory'
    | 'description'
  >,
  id: string,
): ClassificationPromptItem {
  return {
    id,
    name: target.sampleName,
    restaurantCategory: target.restaurantCategory,
    side: target.side,
    menuCategory: target.brandMenuCategory,
    description: target.description,
  };
}

/**
 * 메뉴 자체의 속성(이름·설명·메뉴 카테고리·식당 카테고리)만 보낸다. 영양성분 숫자는 넣지 않는다(3hyeonS/menu-ranker#52 결정).
 * 장소 id·주소·사용자 정보도 넣지 않는다(docs/restaurant-nutrition-prompt-data-boundary.md).
 */
export function buildClassificationPrompt(
  items: readonly ClassificationPromptItem[],
): string {
  const payload = items.map((item) =>
    Object.fromEntries(
      Object.entries({
        id: item.id,
        name: item.name,
        restaurantCategory: item.restaurantCategory,
        cafe: item.side === 'cafe' ? true : undefined,
        menuCategory: item.menuCategory,
        description: item.description,
      }).filter(([, value]) => value != null && value !== ''),
    ),
  );
  return `한국 식당 메뉴마다 메뉴 분류(class), 메뉴 종류(type), 태그 근거(basis), 태그 3개(protein·balance·lightness)를 매겨.
입력: name(메뉴 이름), restaurantCategory(식당 카테고리), cafe(true면 카페·디저트 가게), 있으면 menuCategory(브랜드가 정한 메뉴 카테고리)·description(메뉴 설명). 영양성분 숫자는 주지 않으니 추측하지 마.

1. class는 다음 중 하나.
- 식사: 끼니가 되는 음식. 술집 안주도 식사다. 식사용 샌드위치·버거·샐러드도 식사다.
- 음료: 술이 아닌 마실 것(커피·차·주스·탄산·스무디·프로틴 음료).
- 주류: 술.
- 디저트: 케이크·아이스크림·떡·쿠키·와플 같은 디저트.
- 빵: 빵·베이커리 제품.
- 사이드: 곁들이는 단품(감자튀김·공기밥·계란찜 등).
- 옵션: 다른 메뉴에 더하는 추가·변경(샷 추가·토핑·사리·곱빼기 추가·사이즈업).
- 소스: 소스·드레싱·양념.
- 다인분: 2~3인분 이상, 패밀리, 파티팩처럼 여럿이 먹는 양.
- 키즈: 어린이 메뉴.
- 세트: 단품에 음료·사이드를 묶은 구성.
- 비음식: 먹는 것이 아닌 항목(용기·일회용품·쿠폰·콜키지·배달팁). '반달돈까스(일회용 케찹 포함)'처럼 음식 이름에 붙은 말은 음식이다.
2. type: 일반적인 음식 종류 이름 한 단어(예: 포케, 비빔밥, 돈까스, 아메리카노). 모르면 null.
3. basis
- explicit: 이름·설명에 주재료가 드러난다(예: 연어 포케, 닭가슴살 곡물 샐러드).
- typical: 재료가 적혀 있지 않아 그 메뉴 종류의 흔한 구성으로 추정했다(포케 = 밥 + 생선·고기 + 채소, 비빔밥 = 밥 + 나물 + 달걀).
- unknown: 이름만으로 종류도 알 수 없다(예: 그린볼 시그니처, 오늘의 메뉴). 이때 세 태그는 모두 3.
4. 태그는 1~5 정수. 비음식이면 세 태그 모두 null. cafe가 true인 음료는 protein·balance를 1로 둬(프로틴 음료도 같음).
protein(단백질 중심: 고기·생선·달걀·두부·콩이 주재료인 정도)
- 5 단백질 재료가 중심이고 양도 많음: 닭가슴살 스테이크, 연어 스테이크, 수육, 두부 스테이크, 그릴드 치킨
- 4 단백질 재료가 주재료, 밥·면·빵과 함께: 연어 포케, 닭가슴살 샐러드, 회덮밥, 제육덮밥
- 3 단백질 재료가 들어가지만 주재료는 아님: 비빔밥(달걀), 참치김밥, 클럽 샌드위치, 순두부찌개
- 2 단백질 재료가 토핑 정도: 야채김밥, 토마토 파스타, 떡볶이(달걀), 마르게리타 피자
- 1 거의 없음: 공기밥, 감자튀김, 빵, 디저트, 대부분의 음료(프로틴 음료 제외)
balance(구성 균형: 탄수화물(밥·면·빵)·단백질·채소가 고루 있는 정도)
- 5 셋이 모두 뚜렷: 연어 포케, 제육 정식, 비빔밥, 닭가슴살 곡물 샐러드
- 4 셋 다 있으나 하나가 적음: 샌드위치, 채소 들어간 덮밥, 쌀국수
- 3 둘만 뚜렷: 돈까스 + 밥, 닭가슴살 샐러드(탄수화물 없음), 김치볶음밥
- 2 한 가지가 대부분, 나머지는 조금: 짜장면, 떡볶이, 크림 파스타
- 1 한 가지뿐: 공기밥, 감자튀김, 디저트, 음료
lightness(가벼움: 튀김·크림·치즈·대용량이 아닌 정도)
- 5 생·찜·구이, 소스 적음, 1인분 보통: 샐러드, 회, 찜, 수비드 닭가슴살, 아메리카노
- 4 일반 조리, 소스 보통: 비빔밥, 맑은 국·탕, 덮밥
- 3 볶음·진한 양념이거나 양이 많은 편: 제육볶음, 김치볶음밥, 라떼
- 2 튀김 또는 크림·치즈: 돈까스, 크림 파스타, 치즈 떡볶이
- 1 튀김 + 크림·치즈, 또는 대용량·곱빼기·라지: 치즈 돈까스, 피자, 휘핑 프라푸치노, 곱빼기
- 이름에 양이 드러나면(대·특·L·라지·곱빼기·2인분 등) lightness에 반영해.

설명 없이 JSON 배열만 반환해. 입력 순서와 id를 보존해.
형식: [{"id":"1","class":"식사","type":"포케","basis":"explicit","protein":4,"balance":5,"lightness":5}]
입력:
${JSON.stringify(payload)}`;
}

// ---------------------------------------------------------------------------
// 응답 검증과 규칙 적용

export interface ParsedClassification {
  menuClass: MenuClass | null;
  menuType: string | null;
  basis: MenuTagBasis | null;
  scores: TagScores;
}

function parseScore(value: unknown): number | null {
  const number = typeof value === 'string' ? Number(value.trim()) : value;
  return typeof number === 'number' &&
    Number.isInteger(number) &&
    number >= 1 &&
    number <= 5
    ? number
    : null;
}

function parseMenuType(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.toLowerCase() === 'null') return null;
  return text.slice(0, MENU_TYPE_MAX_LENGTH);
}

/** 응답 배열에서 id별 항목을 읽는다. 값이 틀린 필드는 null로 두고, 완전한지는 finalizeClassification이 정한다. */
export function parseClassificationResponse(
  value: unknown,
  ids: readonly string[],
): Map<string, ParsedClassification> {
  const result = new Map<string, ParsedClassification>();
  if (!Array.isArray(value)) return result;
  const wanted = new Set(ids);
  for (const item of value) {
    if (item == null || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = String(row.id ?? '');
    if (!wanted.has(id) || result.has(id)) continue;
    const label = typeof row.class === 'string' ? row.class.trim() : '';
    const basis = typeof row.basis === 'string' ? row.basis.trim() : '';
    result.set(id, {
      menuClass: MENU_CLASS_BY_LABEL.get(label) ?? null,
      menuType: parseMenuType(row.type),
      basis: (MENU_TAG_BASES as readonly string[]).includes(basis)
        ? (basis as MenuTagBasis)
        : null,
      scores: {
        protein: parseScore(row.protein),
        balance: parseScore(row.balance),
        lightness: parseScore(row.lightness),
      },
    });
  }
  return result;
}

export interface FinalClassification {
  /** 분류와 필요한 태그가 모두 있으면 true. false면 형식 재질문 대상이고, 그래도 false면 failed로 남긴다. */
  complete: boolean;
  menuClass: MenuClass | null;
  menuType: string | null;
  basis: MenuTagBasis | null;
  lowConfidence: boolean | null;
  tagRule: MenuTagRule | null;
  scores: TagScores;
}

const NULL_SCORES: TagScores = {
  protein: null,
  balance: null,
  lightness: null,
};

/**
 * 제안서 3·9장 규칙을 적용한다.
 * - 비음식: 태그를 매기지 않는다(NULL).
 * - basis unknown: 세 태그 3점 + 확신 낮음.
 * - 카페 쪽 식당의 음료: 단백질 중심·구성 균형 1 고정(AI 값을 쓰지 않음). 가벼움만 AI 값.
 * - basis typical·unknown이면 확신 낮음.
 */
export function finalizeClassification(
  parsed: ParsedClassification | null | undefined,
  side: RestaurantSide,
): FinalClassification {
  const menuClass = parsed?.menuClass ?? null;
  const base = {
    menuClass,
    menuType: parsed?.menuType ?? null,
  };
  if (!parsed || !menuClass) {
    return {
      ...base,
      complete: false,
      basis: null,
      lowConfidence: null,
      tagRule: null,
      scores: { ...NULL_SCORES },
    };
  }
  if (menuClass === 'non_food') {
    return {
      ...base,
      complete: true,
      basis: null,
      lowConfidence: null,
      tagRule: null,
      scores: { ...NULL_SCORES },
    };
  }
  const basis = parsed.basis;
  const cafeDrink = side === 'cafe' && menuClass === 'drink';
  let scores: TagScores = { ...parsed.scores };
  let tagRule: MenuTagRule | null = null;
  if (basis === 'unknown') {
    scores = { protein: 3, balance: 3, lightness: 3 };
    tagRule = 'unknown_type';
  }
  if (cafeDrink) {
    scores = { ...scores, protein: 1, balance: 1 };
    tagRule = 'cafe_drink';
  }
  const complete =
    basis != null && TAG_KEYS.every((tag) => scores[tag] != null);
  return {
    ...base,
    complete,
    basis,
    lowConfidence: basis == null ? null : basis !== 'explicit',
    tagRule: complete ? tagRule : null,
    scores: complete ? scores : { ...NULL_SCORES },
  };
}

// ---------------------------------------------------------------------------
// 결과 레코드(JSONL 한 줄)

export interface ClassificationRecord {
  menuKey: string;
  scope: MenuClassificationScope;
  menuName: string;
  portion: MenuPortion;
  side: RestaurantSide;
  brandKey: string | null;
  brandMenuCategory: string | null;
  sampleName: string;
  restaurantCategory: string | null;
  status: MenuClassificationStatus;
  menuClass: MenuClass | null;
  menuType: string | null;
  proteinScore: number | null;
  balanceScore: number | null;
  lightnessScore: number | null;
  tagBasis: MenuTagBasis | null;
  lowConfidence: boolean | null;
  tagRule: MenuTagRule | null;
  model: string | null;
  promptVersion: string;
  inputTokens: number;
  outputTokens: number;
  error: string | null;
  classifiedAt: string;
  storeCount?: number;
  rowCount?: number;
}

export function buildClassificationRecord(
  target: ClassificationTarget,
  final: FinalClassification,
  meta: {
    model: string | null;
    inputTokens: number;
    outputTokens: number;
    error: string | null;
    now: Date;
  },
): ClassificationRecord {
  return {
    menuKey: target.key,
    scope: target.scope,
    menuName: target.menuName,
    portion: target.portion,
    side: target.side,
    brandKey: target.brandKey,
    brandMenuCategory: target.brandMenuCategory,
    sampleName: target.sampleName,
    restaurantCategory: target.restaurantCategory,
    status: final.complete ? 'ok' : 'failed',
    menuClass: final.menuClass,
    menuType: final.menuType,
    proteinScore: final.scores.protein,
    balanceScore: final.scores.balance,
    lightnessScore: final.scores.lightness,
    tagBasis: final.basis,
    lowConfidence: final.lowConfidence,
    tagRule: final.tagRule,
    model: meta.model,
    promptVersion: CLASSIFICATION_PROMPT_VERSION,
    inputTokens: meta.inputTokens,
    outputTokens: meta.outputTokens,
    error: final.complete
      ? null
      : (meta.error ?? 'missing or invalid response item').slice(
          0,
          ERROR_MAX_LENGTH,
        ),
    classifiedAt: meta.now.toISOString(),
    storeCount: target.storeCount,
    rowCount: target.rowCount,
  };
}

const HEX64 = /^[0-9a-f]{64}$/;

function isScoreOrNull(value: unknown): boolean {
  return value === null || parseScore(value) === value;
}

function optionalText(value: unknown, max: number): boolean {
  return value === null || (typeof value === 'string' && value.length <= max);
}

/**
 * JSONL 줄 하나를 검증한다. 형식이 틀리거나 키가 키 필드와 맞지 않으면 null(중단으로 덜 쓰인 줄, 규칙이 바뀐 파일 등).
 * ok 레코드는 분류와 (비음식이 아니면) 세 태그·근거가 모두 있어야 한다.
 */
export function parseClassificationRecord(
  value: unknown,
): ClassificationRecord | null {
  if (value == null || typeof value !== 'object') return null;
  const record = value as ClassificationRecord;
  if (
    typeof record.menuKey !== 'string' ||
    !HEX64.test(record.menuKey) ||
    (record.scope !== 'kakao' && record.scope !== 'brand') ||
    typeof record.menuName !== 'string' ||
    !record.menuName ||
    record.menuName.length > BRANCH_MENU_NAME_MAX_LENGTH ||
    !MENU_PORTIONS.includes(record.portion) ||
    !RESTAURANT_SIDES.includes(record.side) ||
    typeof record.sampleName !== 'string' ||
    !record.sampleName ||
    !optionalText(record.restaurantCategory, CATEGORY_MAX_LENGTH) ||
    !optionalText(record.brandMenuCategory, 100) ||
    !optionalText(record.menuType, MENU_TYPE_MAX_LENGTH) ||
    (record.status !== 'ok' && record.status !== 'failed') ||
    !(record.menuClass === null || MENU_CLASSES.includes(record.menuClass)) ||
    !(record.tagBasis === null || MENU_TAG_BASES.includes(record.tagBasis)) ||
    !(
      record.lowConfidence === null || typeof record.lowConfidence === 'boolean'
    ) ||
    !isScoreOrNull(record.proteinScore) ||
    !isScoreOrNull(record.balanceScore) ||
    !isScoreOrNull(record.lightnessScore) ||
    typeof record.promptVersion !== 'string' ||
    !record.promptVersion ||
    typeof record.classifiedAt !== 'string' ||
    Number.isNaN(Date.parse(record.classifiedAt))
  ) {
    return null;
  }
  const expectedKey =
    record.scope === 'kakao'
      ? kakaoMenuClassificationKey({
          normalizedName: record.menuName,
          portion: record.portion,
          side: record.side,
        })
      : typeof record.brandKey === 'string' && record.brandKey
        ? brandMenuClassificationKey({
            brandKey: record.brandKey,
            menuName: record.menuName,
            menuCategory: record.brandMenuCategory,
          })
        : null;
  if (expectedKey !== record.menuKey) return null;
  if (record.status === 'ok') {
    if (record.menuClass == null) return null;
    const scores = [
      record.proteinScore,
      record.balanceScore,
      record.lightnessScore,
    ];
    if (record.menuClass === 'non_food') {
      if (scores.some((score) => score != null)) return null;
    } else if (
      record.tagBasis == null ||
      scores.some((score) => score == null)
    ) {
      return null;
    }
  } else if (
    [record.proteinScore, record.balanceScore, record.lightnessScore].some(
      (score) => score != null,
    )
  ) {
    return null;
  }
  return record;
}

/** 적재용 행. 컬럼 순서·이름은 RestaurantMenuClassificationEntity와 같다. */
export function toClassificationRow(record: ClassificationRecord) {
  return {
    menuKey: record.menuKey,
    scope: record.scope,
    menuName: record.menuName,
    portion: record.portion,
    restaurantSide: record.side,
    brandKey: record.brandKey ?? null,
    brandMenuCategory: record.brandMenuCategory ?? null,
    sampleName: record.sampleName.slice(0, 255),
    restaurantCategory: record.restaurantCategory ?? null,
    status: record.status,
    menuClass: record.menuClass,
    menuType: record.menuType,
    proteinScore: record.proteinScore,
    balanceScore: record.balanceScore,
    lightnessScore: record.lightnessScore,
    tagBasis: record.tagBasis,
    lowConfidence: record.lowConfidence,
    tagRule: record.tagRule ?? null,
    model: record.model ?? null,
    promptVersion: record.promptVersion,
    inputTokens: record.inputTokens ?? null,
    outputTokens: record.outputTokens ?? null,
    error: record.error ? record.error.slice(0, ERROR_MAX_LENGTH) : null,
    classifiedAt: new Date(record.classifiedAt),
  };
}

/** upsert할 때 갱신할 컬럼(menu_key 제외). */
export const CLASSIFICATION_UPDATE_COLUMNS = [
  'scope',
  'menu_name',
  'portion',
  'restaurant_side',
  'brand_key',
  'brand_menu_category',
  'sample_name',
  'restaurant_category',
  'status',
  'menu_class',
  'menu_type',
  'protein_score',
  'balance_score',
  'lightness_score',
  'tag_basis',
  'low_confidence',
  'tag_rule',
  'model',
  'prompt_version',
  'input_tokens',
  'output_tokens',
  'error',
  'classified_at',
] as const;

/** 적재 계획 요약. 파일 순서대로 넣으면 같은 키는 나중 ok가 이기고, failed는 ok를 덮지 않는다. */
export class ClassificationImportSummary {
  lineCount = 0;
  invalidLineCount = 0;
  okLineCount = 0;
  failedLineCount = 0;
  private readonly okByKey = new Map<string, boolean>();
  private readonly finalByKey = new Map<
    string,
    Pick<
      ClassificationRecord,
      'scope' | 'side' | 'menuClass' | 'lowConfidence' | 'tagRule' | 'status'
    >
  >();

  add(value: unknown): ClassificationRecord | null {
    this.lineCount += 1;
    const record = parseClassificationRecord(value);
    if (!record) {
      this.invalidLineCount += 1;
      return null;
    }
    const pick = {
      scope: record.scope,
      side: record.side,
      menuClass: record.menuClass,
      lowConfidence: record.lowConfidence,
      tagRule: record.tagRule,
      status: record.status,
    };
    if (record.status === 'ok') {
      this.okLineCount += 1;
      this.okByKey.set(record.menuKey, true);
      this.finalByKey.set(record.menuKey, pick);
    } else {
      this.failedLineCount += 1;
      if (!this.okByKey.get(record.menuKey)) {
        this.okByKey.set(record.menuKey, false);
        this.finalByKey.set(record.menuKey, pick);
      }
    }
    return record;
  }

  toJSON() {
    const count = (pick: (value: { [key: string]: unknown }) => unknown) => {
      const result: Record<string, number> = {};
      for (const value of this.finalByKey.values()) {
        const label = String(pick(value) ?? 'null');
        result[label] = (result[label] ?? 0) + 1;
      }
      return result;
    };
    return {
      lineCount: this.lineCount,
      invalidLineCount: this.invalidLineCount,
      okLineCount: this.okLineCount,
      failedLineCount: this.failedLineCount,
      keyCount: this.finalByKey.size,
      // ok가 하나도 없어 태그 없이(status failed) 넣는 키. DB에 ok가 이미 있으면 덮지 않는다.
      failedOnlyKeyCount: [...this.okByKey.values()].filter((ok) => !ok).length,
      byScope: count((value) => value.scope),
      bySide: count((value) => value.side),
      byClass: count((value) => value.menuClass),
      // ok 키 중 '확신 낮음'(태그 근거 typical·unknown)
      lowConfidenceCount: [...this.finalByKey.values()].filter(
        (value) => value.status === 'ok' && value.lowConfidence === true,
      ).length,
      byTagRule: count((value) => value.tagRule),
    };
  }
}

// ---------------------------------------------------------------------------
// 토큰·비용 추정(--dry-run)

export interface ClassificationRunEstimate {
  menuCount: number;
  requestCount: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** 동시성만으로 본 이론 시간(분). RPM·재시도는 빼고 계산한다. */
  estimatedMinutes: number;
  /** --rpm 제한만으로 본 최소 시간(분) */
  rpmLimitedMinutes: number;
}

/** 실제 프롬프트를 만들어 글자 수로 입력 토큰을 세고(3hyeonS/menu-ranker#41 보정값), 출력은 메뉴당 고정값으로 잡는다. */
export function estimateClassificationRun(
  targets: readonly ClassificationTarget[],
  options: {
    batchSize: number;
    concurrency: number;
    rpm: number;
    prices: TokenPrices;
  },
): ClassificationRunEstimate {
  let inputTokens = 0;
  let requestCount = 0;
  for (let start = 0; start < targets.length; start += options.batchSize) {
    const items = targets
      .slice(start, start + options.batchSize)
      .map((target, index) => toPromptItem(target, String(index + 1)));
    inputTokens += Math.ceil(
      buildClassificationPrompt(items).length * INPUT_TOKENS_PER_CHAR,
    );
    requestCount += 1;
  }
  const outputTokens = targets.length * CLASSIFICATION_OUTPUT_TOKENS_PER_MENU;
  const round = (value: number, digits: number) =>
    Math.round(value * 10 ** digits) / 10 ** digits;
  return {
    menuCount: targets.length,
    requestCount,
    inputTokens,
    outputTokens,
    costUsd: round(costUsd(inputTokens, outputTokens, options.prices), 2),
    estimatedMinutes: round(
      (Math.ceil(requestCount / options.concurrency) *
        CLASSIFICATION_BATCH_LATENCY_SECONDS) /
        60,
      1,
    ),
    rpmLimitedMinutes: round(requestCount / options.rpm, 1),
  };
}

// ---------------------------------------------------------------------------
// 시범 평가(제안서 9장 예시 메뉴 + 3장 분류 예)

export interface ClassificationEvaluationCase {
  name: string;
  restaurantCategory: string;
  side: RestaurantSide;
  /** 허용하는 분류(하나라도 맞으면 정답) */
  classes: readonly MenuClass[];
  /** 제안서 9장 표에 그 메뉴(또는 같은 종류)가 예로 나온 태그만 적는다. */
  scores?: Partial<Record<TagKey, number>>;
  /** 종류를 알 수 없는 예(확신 낮음 + 3점 기대) */
  expectUnknown?: boolean;
}

const MEAL: readonly MenuClass[] = ['meal'];

/**
 * 제안서 9장 점수표 예시와 3장 분류 예. 예시 메뉴가 프롬프트에도 들어 있으므로 "점수표를 따르는지"를 보는 검사다.
 * 실제 메뉴의 품질은 평가 스크립트의 --sample(매장 수 상위 실제 메뉴)을 사람이 본다.
 */
export const CLASSIFICATION_EVALUATION_CASES: readonly ClassificationEvaluationCase[] =
  [
    // 단백질 중심 5
    {
      name: '닭가슴살 스테이크',
      restaurantCategory: '양식 > 스테이크,립',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 5 },
    },
    {
      name: '연어 스테이크',
      restaurantCategory: '양식',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 5 },
    },
    {
      name: '수육',
      restaurantCategory: '한식 > 육류,고기',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 5 },
    },
    {
      name: '두부 스테이크',
      restaurantCategory: '양식',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 5 },
    },
    {
      name: '그릴드 치킨',
      restaurantCategory: '양식',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 5 },
    },
    // 단백질 중심 4 · 구성 균형 5
    {
      name: '연어 포케',
      restaurantCategory: '샐러드',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 4, balance: 5 },
    },
    {
      name: '닭가슴살 샐러드',
      restaurantCategory: '샐러드',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 4, balance: 3 },
    },
    {
      name: '회덮밥',
      restaurantCategory: '일식 > 회',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 4, lightness: 4 },
    },
    {
      name: '제육덮밥',
      restaurantCategory: '한식',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 4 },
    },
    // 단백질 중심 3
    {
      name: '비빔밥',
      restaurantCategory: '한식',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 3, balance: 5, lightness: 4 },
    },
    {
      name: '참치김밥',
      restaurantCategory: '분식 > 김밥',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 3 },
    },
    {
      name: '클럽 샌드위치',
      restaurantCategory: '양식 > 샌드위치',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 3, balance: 4 },
    },
    {
      name: '순두부찌개',
      restaurantCategory: '한식 > 찌개,전골',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 3 },
    },
    // 단백질 중심 2
    {
      name: '야채김밥',
      restaurantCategory: '분식 > 김밥',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 2 },
    },
    {
      name: '토마토 파스타',
      restaurantCategory: '양식 > 이탈리안',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 2 },
    },
    {
      name: '떡볶이',
      restaurantCategory: '분식',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 2, balance: 2 },
    },
    {
      name: '마르게리타 피자',
      restaurantCategory: '양식 > 피자',
      side: 'meal',
      classes: MEAL,
      scores: { protein: 2, lightness: 1 },
    },
    // 단백질 중심 1 · 구성 균형 1
    {
      name: '공기밥',
      restaurantCategory: '한식',
      side: 'meal',
      classes: ['side', 'option'],
      scores: { protein: 1, balance: 1 },
    },
    {
      name: '감자튀김',
      restaurantCategory: '패스트푸드',
      side: 'meal',
      classes: ['side'],
      scores: { protein: 1, balance: 1 },
    },
    {
      name: '버터 크루아상',
      restaurantCategory: '간식 > 제과,베이커리',
      side: 'cafe',
      classes: ['bread'],
      scores: { protein: 1 },
    },
    {
      name: '티라미수',
      restaurantCategory: '카페 > 디저트카페',
      side: 'cafe',
      classes: ['dessert'],
      scores: { protein: 1, balance: 1 },
    },
    // 구성 균형
    {
      name: '제육 정식',
      restaurantCategory: '한식',
      side: 'meal',
      classes: MEAL,
      scores: { balance: 5 },
    },
    {
      name: '닭가슴살 곡물 샐러드',
      restaurantCategory: '샐러드',
      side: 'meal',
      classes: MEAL,
      scores: { balance: 5 },
    },
    {
      name: '쌀국수',
      restaurantCategory: '아시아음식 > 베트남음식',
      side: 'meal',
      classes: MEAL,
      scores: { balance: 4 },
    },
    {
      name: '돈까스 + 밥',
      restaurantCategory: '일식 > 돈까스,우동',
      side: 'meal',
      classes: MEAL,
      scores: { balance: 3 },
    },
    {
      name: '김치볶음밥',
      restaurantCategory: '한식',
      side: 'meal',
      classes: MEAL,
      scores: { balance: 3, lightness: 3 },
    },
    {
      name: '짜장면',
      restaurantCategory: '중식 > 중국요리',
      side: 'meal',
      classes: MEAL,
      scores: { balance: 2 },
    },
    {
      name: '크림 파스타',
      restaurantCategory: '양식 > 이탈리안',
      side: 'meal',
      classes: MEAL,
      scores: { balance: 2, lightness: 2 },
    },
    // 가벼움
    {
      name: '그린 샐러드',
      restaurantCategory: '샐러드',
      side: 'meal',
      classes: MEAL,
      scores: { lightness: 5 },
    },
    {
      name: '모둠회',
      restaurantCategory: '일식 > 회',
      side: 'meal',
      classes: MEAL,
      scores: { lightness: 5 },
    },
    {
      name: '생선찜',
      restaurantCategory: '한식 > 해물,생선',
      side: 'meal',
      classes: MEAL,
      scores: { lightness: 5 },
    },
    {
      name: '수비드 닭가슴살',
      restaurantCategory: '샐러드',
      side: 'meal',
      classes: MEAL,
      scores: { lightness: 5 },
    },
    {
      name: '아메리카노',
      restaurantCategory: '카페 > 커피전문점',
      side: 'cafe',
      classes: ['drink'],
      scores: { protein: 1, balance: 1, lightness: 5 },
    },
    {
      name: '맑은 대구탕',
      restaurantCategory: '한식 > 해물,생선',
      side: 'meal',
      classes: MEAL,
      scores: { lightness: 4 },
    },
    {
      name: '제육볶음',
      restaurantCategory: '한식',
      side: 'meal',
      classes: MEAL,
      scores: { lightness: 3 },
    },
    {
      name: '카페라떼',
      restaurantCategory: '카페 > 커피전문점',
      side: 'cafe',
      classes: ['drink'],
      scores: { protein: 1, balance: 1, lightness: 3 },
    },
    {
      name: '돈까스',
      restaurantCategory: '일식 > 돈까스,우동',
      side: 'meal',
      classes: MEAL,
      scores: { lightness: 2 },
    },
    {
      name: '치즈 떡볶이',
      restaurantCategory: '분식',
      side: 'meal',
      classes: MEAL,
      scores: { lightness: 2 },
    },
    {
      name: '치즈 돈까스',
      restaurantCategory: '일식 > 돈까스,우동',
      side: 'meal',
      classes: MEAL,
      scores: { lightness: 1 },
    },
    {
      name: '페퍼로니 피자',
      restaurantCategory: '양식 > 피자',
      side: 'meal',
      classes: MEAL,
      scores: { lightness: 1 },
    },
    {
      name: '자바칩 프라푸치노(휘핑)',
      restaurantCategory: '카페 > 커피전문점',
      side: 'cafe',
      classes: ['drink'],
      scores: { protein: 1, balance: 1, lightness: 1 },
    },
    {
      name: '짜장면 곱빼기',
      restaurantCategory: '중식 > 중국요리',
      side: 'meal',
      classes: MEAL,
      scores: { lightness: 1 },
    },
    {
      name: '프로틴 쉐이크',
      restaurantCategory: '카페 > 커피전문점',
      side: 'cafe',
      classes: ['drink'],
      scores: { protein: 1, balance: 1 },
    },
    // 종류를 알 수 없음
    {
      name: '그린볼 시그니처',
      restaurantCategory: '샐러드',
      side: 'meal',
      classes: MEAL,
      expectUnknown: true,
    },
    {
      name: '오늘의 메뉴',
      restaurantCategory: '한식',
      side: 'meal',
      classes: MEAL,
      expectUnknown: true,
    },
    // 분류(제안서 3장)
    {
      name: '제로콜라',
      restaurantCategory: '한식',
      side: 'meal',
      classes: ['drink'],
    },
    {
      name: '소주',
      restaurantCategory: '한식 > 육류,고기 > 삼겹살',
      side: 'meal',
      classes: ['alcohol'],
    },
    {
      name: '골뱅이무침',
      restaurantCategory: '술집 > 호프,요리주점',
      side: 'meal',
      classes: MEAL,
    },
    {
      name: '모둠 튀김',
      restaurantCategory: '술집 > 실내포장마차',
      side: 'meal',
      classes: MEAL,
    },
    {
      name: '라면사리',
      restaurantCategory: '한식 > 찌개,전골',
      side: 'meal',
      classes: ['option'],
    },
    {
      name: '치즈 추가',
      restaurantCategory: '분식',
      side: 'meal',
      classes: ['option'],
    },
    {
      name: '샷 추가',
      restaurantCategory: '카페 > 커피전문점',
      side: 'cafe',
      classes: ['option'],
    },
    {
      name: '오리엔탈 드레싱',
      restaurantCategory: '샐러드',
      side: 'meal',
      classes: ['sauce'],
    },
    {
      name: '보쌈(2인분)',
      restaurantCategory: '한식 > 족발,보쌈',
      side: 'meal',
      classes: ['multi_serving'],
    },
    {
      name: '치킨 파티팩',
      restaurantCategory: '치킨',
      side: 'meal',
      classes: ['multi_serving'],
    },
    {
      name: '어린이 돈까스',
      restaurantCategory: '일식 > 돈까스,우동',
      side: 'meal',
      classes: ['kids'],
    },
    {
      name: '불고기버거 세트',
      restaurantCategory: '패스트푸드',
      side: 'meal',
      classes: ['set'],
    },
    {
      name: '포장용기',
      restaurantCategory: '한식',
      side: 'meal',
      classes: ['non_food'],
    },
    {
      name: '콜키지',
      restaurantCategory: '양식 > 이탈리안',
      side: 'meal',
      classes: ['non_food'],
    },
    {
      name: '배달팁',
      restaurantCategory: '치킨',
      side: 'meal',
      classes: ['non_food'],
    },
    {
      name: '반달돈까스(일회용 케찹 포함)',
      restaurantCategory: '분식',
      side: 'meal',
      classes: MEAL,
    },
    {
      name: '딸기 생크림 케이크',
      restaurantCategory: '간식 > 제과,베이커리',
      side: 'cafe',
      classes: ['dessert'],
    },
    {
      name: '바닐라 아이스크림',
      restaurantCategory: '간식 > 아이스크림',
      side: 'cafe',
      classes: ['dessert'],
    },
  ];

export interface ClassificationEvaluationRow {
  testCase: ClassificationEvaluationCase;
  record: ClassificationRecord;
}

export interface ClassificationEvaluationSummary {
  count: number;
  failedCount: number;
  classAccuracy: number | null;
  byTag: Record<
    TagKey,
    { evaluated: number; exact: number | null; withinOne: number | null }
  >;
  unknownCases: { evaluated: number; matched: number };
  mismatches: Array<{
    name: string;
    expected: {
      classes: readonly MenuClass[];
      scores?: Partial<Record<TagKey, number>>;
      expectUnknown?: boolean;
    };
    actual: {
      status: MenuClassificationStatus;
      menuClass: MenuClass | null;
      scores: TagScores;
      tagBasis: MenuTagBasis | null;
    };
  }>;
}

export function summarizeClassificationEvaluation(
  rows: readonly ClassificationEvaluationRow[],
): ClassificationEvaluationSummary {
  const ratio = (hit: number, total: number) =>
    total ? Math.round((hit / total) * 10_000) / 10_000 : null;
  const ok = rows.filter((row) => row.record.status === 'ok');
  const byTag = Object.fromEntries(
    TAG_KEYS.map((tag) => {
      const pairs = ok
        .map((row) => ({
          expected: row.testCase.scores?.[tag],
          actual: scoreOf(row.record, tag),
        }))
        .filter(
          (pair): pair is { expected: number; actual: number } =>
            pair.expected != null && pair.actual != null,
        );
      return [
        tag,
        {
          evaluated: pairs.length,
          exact: ratio(
            pairs.filter((pair) => pair.actual === pair.expected).length,
            pairs.length,
          ),
          withinOne: ratio(
            pairs.filter((pair) => Math.abs(pair.actual - pair.expected) <= 1)
              .length,
            pairs.length,
          ),
        },
      ];
    }),
  ) as ClassificationEvaluationSummary['byTag'];
  const classHits = rows.filter(
    (row) =>
      row.record.menuClass != null &&
      row.testCase.classes.includes(row.record.menuClass),
  ).length;
  const unknown = rows.filter((row) => row.testCase.expectUnknown);
  const isMismatch = (row: ClassificationEvaluationRow) =>
    row.record.status !== 'ok' ||
    row.record.menuClass == null ||
    !row.testCase.classes.includes(row.record.menuClass) ||
    (row.testCase.expectUnknown && row.record.tagBasis !== 'unknown') ||
    TAG_KEYS.some((tag) => {
      const expected = row.testCase.scores?.[tag];
      return expected != null && scoreOf(row.record, tag) !== expected;
    });
  return {
    count: rows.length,
    failedCount: rows.length - ok.length,
    classAccuracy: ratio(classHits, rows.length),
    byTag,
    unknownCases: {
      evaluated: unknown.length,
      matched: unknown.filter((row) => row.record.tagBasis === 'unknown')
        .length,
    },
    mismatches: rows.filter(isMismatch).map((row) => ({
      name: row.testCase.name,
      expected: {
        classes: row.testCase.classes,
        scores: row.testCase.scores,
        expectUnknown: row.testCase.expectUnknown,
      },
      actual: {
        status: row.record.status,
        menuClass: row.record.menuClass,
        scores: {
          protein: row.record.proteinScore,
          balance: row.record.balanceScore,
          lightness: row.record.lightnessScore,
        },
        tagBasis: row.record.tagBasis,
      },
    })),
  };
}

function scoreOf(record: ClassificationRecord, tag: TagKey): number | null {
  return tag === 'protein'
    ? record.proteinScore
    : tag === 'balance'
      ? record.balanceScore
      : record.lightnessScore;
}

/** 평가 예시를 분류 대상으로 만든다(키는 개인 식당 규칙으로 계산). */
export function evaluationCaseTarget(
  testCase: ClassificationEvaluationCase,
): ClassificationTarget {
  const parts = kakaoMenuClassificationKeyParts(testCase.name, null);
  const target: ClassificationTarget = {
    key: kakaoMenuClassificationKey({ ...parts, side: testCase.side }),
    scope: 'kakao',
    menuName: parts.normalizedName,
    portion: parts.portion,
    side: testCase.side,
    brandKey: null,
    brandMenuCategory: null,
    sampleName: testCase.name,
    restaurantCategory: testCase.restaurantCategory,
    description: null,
    storeCount: 0,
    rowCount: 0,
  };
  return target;
}
