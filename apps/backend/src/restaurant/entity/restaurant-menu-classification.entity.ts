import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  MenuClassificationScope,
  MenuPortion,
  RestaurantSide,
} from '../../utils/menu-classification-key.util';

/**
 * 메뉴 분류(제안서 2·3장). 저장 값은 코드, 프롬프트·문서의 이름은 괄호 안 한국어다.
 * meal(식사, 술집 안주 포함) · drink(음료) · alcohol(주류) · dessert(디저트) · bread(빵) · side(사이드)
 * · option(옵션: 샷·토핑·사리·곱빼기·사이즈업) · sauce(소스·드레싱) · multi_serving(다인분: 2~3인분·패밀리·파티팩)
 * · kids(키즈) · set(세트) · non_food(비음식: 용기·일회용품·쿠폰·콜키지·배달팁)
 */
export const MENU_CLASSES = [
  'meal',
  'drink',
  'alcohol',
  'dessert',
  'bread',
  'side',
  'option',
  'sauce',
  'multi_serving',
  'kids',
  'set',
  'non_food',
] as const;
export type MenuClass = (typeof MENU_CLASSES)[number];

/**
 * 태그 근거(제안서 9장 '재료를 아는 방법').
 * explicit: 이름·설명에 재료가 적혀 있음 / typical: 메뉴 종류의 흔한 구성으로 추정(확신 낮음)
 * / unknown: 종류도 알 수 없음(세 태그 3점 + 확신 낮음)
 */
export const MENU_TAG_BASES = ['explicit', 'typical', 'unknown'] as const;
export type MenuTagBasis = (typeof MENU_TAG_BASES)[number];

export type MenuClassificationStatus = 'ok' | 'failed';

/**
 * AI가 아니라 규칙으로 정한 태그.
 * cafe_drink: 카페 쪽 식당 음료의 단백질 중심·구성 균형을 1로 고정(제안서 9장, 프로틴 음료 포함)
 * unknown_type: 종류를 알 수 없어 세 태그를 3으로 둠
 */
export type MenuTagRule = 'cafe_drink' | 'unknown_type';

/**
 * 식당 메뉴 분류·AI 태그(3hyeonS/menu-ranker#52). 메뉴마다 AI로 한 번 매겨 저장하고, 순위는 요청마다 계산한다(3hyeonS/menu-ranker#53).
 * - 개인 식당: 카카오 지점 메뉴를 3hyeonS/menu-ranker#41 정규화 메뉴명 + 양 표기 등급 + 식당 쪽으로 묶은 단위(FK 없음)
 * - 브랜드: restaurant.normalized_name + restaurant_menu 메뉴명 + 메뉴 카테고리 단위(FK 없음, restaurant:import로 id가 바뀌어도 이어짐)
 * 조회 키 `menu_key`는 `src/utils/menu-classification-key.util.ts`로 만든다.
 * `restaurant:menu-class:import`가 menu_key 기준으로 upsert한다. 태그는 영양성분 숫자를 보지 않고 매긴다.
 */
@Entity('restaurant_menu_classification')
export class RestaurantMenuClassificationEntity {
  @PrimaryGeneratedColumn({ type: 'int' })
  id: number;

  // sha256 hex. 개인 식당·브랜드 키를 한 컬럼에서 유일하게 한다.
  @Index('UQ_restaurant_menu_classification_key', { unique: true })
  @Column({ type: 'char', length: 64, name: 'menu_key' })
  menuKey: string;

  @Column({ type: 'varchar', length: 10 })
  scope: MenuClassificationScope;

  // kakao: 3hyeonS/menu-ranker#41 정규화 메뉴명(restaurant_menu_nutrition_estimate.normalized_name과 같은 규칙).
  // brand: restaurant_menu.name 원문.
  @Column({ type: 'varchar', length: 255, name: 'menu_name' })
  menuName: string;

  // kakao만: 양 표기 등급. brand는 메뉴명에서 계산한 참고값.
  @Column({ type: 'varchar', length: 10 })
  portion: MenuPortion;

  @Column({ type: 'varchar', length: 10, name: 'restaurant_side' })
  restaurantSide: RestaurantSide;

  // brand만: restaurant.normalized_name, restaurant_menu.menu_category.
  @Column({ type: 'varchar', length: 255, name: 'brand_key', nullable: true })
  brandKey: string | null;

  @Column({
    type: 'varchar',
    length: 100,
    name: 'brand_menu_category',
    nullable: true,
  })
  brandMenuCategory: string | null;

  // 프롬프트에 넣은 원문 메뉴명(kakao: 그 키에서 가장 많이 쓰인 표기)과 식당 카테고리.
  @Column({ type: 'varchar', length: 255, name: 'sample_name' })
  sampleName: string;

  @Column({
    type: 'varchar',
    length: 255,
    name: 'restaurant_category',
    nullable: true,
  })
  restaurantCategory: string | null;

  // failed: 재시도 후에도 응답을 못 받음 → 태그 없음(순위에서 맨 뒤). 분류만 받았으면 menu_class는 남긴다.
  @Column({ type: 'varchar', length: 10 })
  status: MenuClassificationStatus;

  @Column({ type: 'varchar', length: 20, name: 'menu_class', nullable: true })
  menuClass: MenuClass | null;

  // 메뉴 종류 라벨(짧은 자유 텍스트, 예: 포케·비빔밥). 앱 노출은 별도 결정(3hyeonS/menu-ranker#52 결정 3).
  @Column({ type: 'varchar', length: 50, name: 'menu_type', nullable: true })
  menuType: string | null;

  // 1~5. 비음식·실패는 NULL.
  @Column({ type: 'tinyint', name: 'protein_score', nullable: true })
  proteinScore: number | null;

  @Column({ type: 'tinyint', name: 'balance_score', nullable: true })
  balanceScore: number | null;

  @Column({ type: 'tinyint', name: 'lightness_score', nullable: true })
  lightnessScore: number | null;

  @Column({ type: 'varchar', length: 10, name: 'tag_basis', nullable: true })
  tagBasis: MenuTagBasis | null;

  // '확신 낮음'(tag_basis가 typical·unknown). 순위 동점일 때 뒤로 보낸다(제안서 8장).
  @Column({ type: 'boolean', name: 'low_confidence', nullable: true })
  lowConfidence: boolean | null;

  @Column({ type: 'varchar', length: 20, name: 'tag_rule', nullable: true })
  tagRule: MenuTagRule | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  model: string | null;

  @Column({ type: 'varchar', length: 50, name: 'prompt_version' })
  promptVersion: string;

  // 이 메뉴에 나눠 매긴 토큰 수(묶음 호출 토큰 ÷ 묶음 메뉴 수, 형식 재질문 포함).
  @Column({ type: 'int', name: 'input_tokens', nullable: true })
  inputTokens: number | null;

  @Column({ type: 'int', name: 'output_tokens', nullable: true })
  outputTokens: number | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  error: string | null;

  // 분류 결과 파일에 기록된 생성 시각.
  @Column({ type: 'datetime', precision: 6, name: 'classified_at' })
  classifiedAt: Date;

  @CreateDateColumn({ type: 'datetime', precision: 6 })
  createdAt: Date;

  @UpdateDateColumn({ type: 'datetime', precision: 6 })
  updatedAt: Date;
}
