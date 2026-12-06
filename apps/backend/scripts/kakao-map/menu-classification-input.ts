// 식당 메뉴 분류·AI 태그(3hyeonS/menu-ranker#52) CLI 공용 입력: 브랜드 메뉴(CSV 또는 DB), JSONL 줄 단위 읽기.
// 카카오 개인 식당 메뉴는 3hyeonS/menu-ranker#41의 readKakaoMenus(restaurant:branch-import와 같은 장소 선택)를 그대로 쓴다.
import { createReadStream, existsSync } from 'fs';
import { createInterface } from 'readline';
import { BrandRestaurant } from './kakao-brand-matcher';
import { readCsvFile } from './kakao-menu-nutrition-input';
import { BrandMenuInput } from './menu-classification';

const BRAND_MENU_HEADERS = {
  menuName: '메뉴',
  brand: '브랜드',
  brandCategory: '브랜드 카테고리',
  menuCategory: '메뉴 카테고리',
} as const;

/** 브랜드 공식 메뉴 CSV(수집 규칙 23열 표준, restaurant:import 입력)에서 분류에 쓰는 열만 읽는다. */
export function parseBrandMenuRows(rows: string[][]): BrandMenuInput[] {
  const header = (rows[0] ?? []).map((value) => value.trim());
  const index = Object.fromEntries(
    Object.entries(BRAND_MENU_HEADERS).map(([key, label]) => [
      key,
      header.indexOf(label),
    ]),
  ) as Record<keyof typeof BRAND_MENU_HEADERS, number>;
  const missing = Object.entries(index)
    .filter(([, position]) => position < 0)
    .map(([key]) => BRAND_MENU_HEADERS[key as keyof typeof BRAND_MENU_HEADERS]);
  if (missing.length > 0) {
    throw new Error(`브랜드 메뉴 CSV에 열이 없습니다: ${missing.join(', ')}`);
  }
  return rows.slice(1).flatMap((row) => {
    const cell = (key: keyof typeof BRAND_MENU_HEADERS) =>
      (row[index[key]] ?? '').trim();
    if (!cell('menuName') || !cell('brand')) return [];
    return [
      {
        brand: cell('brand'),
        brandCategory: cell('brandCategory') || null,
        menuName: cell('menuName'),
        menuCategory: cell('menuCategory') || null,
      },
    ];
  });
}

/** 브랜드 메뉴 CSV의 브랜드명(가짜 id). --brands-file이 없을 때 카카오 지점의 브랜드 매칭에 쓴다(3hyeonS/menu-ranker#41과 같은 방식). */
export function brandsOfMenus(
  menus: readonly BrandMenuInput[],
): BrandRestaurant[] {
  return [...new Set(menus.map((menu) => menu.brand).filter(Boolean))].map(
    (name, index) => ({ id: index + 1, name }),
  );
}

export function readBrandMenusCsv(path: string): BrandMenuInput[] {
  if (!existsSync(path)) {
    throw new Error(`브랜드 메뉴 CSV가 없습니다: ${path}`);
  }
  return parseBrandMenuRows(readCsvFile(path));
}

export const BRAND_MENU_SELECT_SQL = `SELECT r.name AS brand, r.normalized_name AS brand_key, r.category AS brand_category,
    m.name AS menu_name, m.menu_category AS menu_category
  FROM restaurant_menu m
  JOIN restaurant r ON r.id = m.restaurant_id`;

/** DB(restaurant_menu + restaurant)에서 브랜드 메뉴를 읽기 전용 트랜잭션으로 읽는다. */
export async function readBrandMenusFromDatabase(): Promise<BrandMenuInput[]> {
  const { default: dataSource } =
    await import('../../src/config/typeorm.datasource');
  await dataSource.initialize();
  const runner = dataSource.createQueryRunner();
  try {
    await runner.query('START TRANSACTION READ ONLY');
    const rows = (await runner.query(BRAND_MENU_SELECT_SQL)) as Array<
      Record<string, unknown>
    >;
    await runner.query('COMMIT');
    return rows.map((row) => ({
      brand: String(row.brand ?? ''),
      brandKey: typeof row.brand_key === 'string' ? row.brand_key : null,
      brandCategory:
        typeof row.brand_category === 'string' ? row.brand_category : null,
      menuName: String(row.menu_name ?? ''),
      menuCategory:
        typeof row.menu_category === 'string' ? row.menu_category : null,
    }));
  } finally {
    await runner.release();
    await dataSource.destroy();
  }
}

/**
 * JSONL을 한 줄씩 읽어 넘긴다(파일 전체를 메모리에 올리지 않는다).
 * JSON이 아닌 줄(중단으로 덜 쓰인 마지막 줄 등)은 undefined로 넘긴다. 빈 줄은 건너뛴다.
 */
export async function forEachJsonLine(
  path: string,
  visit: (value: unknown) => void | Promise<void>,
): Promise<void> {
  const lines = createInterface({
    input: createReadStream(path, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    const text = line.trim();
    if (!text) continue;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = undefined;
    }
    await visit(value);
  }
}
