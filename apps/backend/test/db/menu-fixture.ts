import { DataSource } from 'typeorm';
import {
  canonicalizeMenuSearchName,
  normalizeMenuSearchName,
} from '../../src/utils/menu-name.util';
import { insertReturningId } from './db-test-sql';

export type TestMenuOptions = {
  id?: number;
  brand?: string;
  category?: string;
  /** 있으면 그 사용자의 개인 메뉴, 없으면 공용 메뉴. */
  ownerId?: number;
  isDeleted?: boolean;
  calories?: number;
  protein?: number;
};

/** 모든 메뉴를 지운다. 테스트 파일들이 DB 하나를 함께 쓰므로, 검색 결과 전체를 비교하는 파일은 beforeAll에서 먼저 부른다. */
export async function clearMenus(dataSource: DataSource): Promise<void> {
  await dataSource.query('DELETE FROM menu');
}

/** 메뉴 한 행(weight 100g). 검색용 이름(search_name·canonical_name)은 서비스와 같은 함수로 채운다. */
export async function insertTestMenu(
  dataSource: DataSource,
  name: string,
  options: TestMenuOptions = {},
): Promise<number> {
  const columns: Record<string, unknown> = {
    ...(options.id === undefined ? {} : { id: options.id }),
    data_source: options.ownerId === undefined ? 0 : 1,
    name,
    search_name: normalizeMenuSearchName(name),
    canonical_name: canonicalizeMenuSearchName(name),
    brand: options.brand ?? null,
    category: options.category ?? null,
    unit: 0,
    weight: 100,
    unit_quantity: '1인분',
    calories: options.calories ?? 100,
    protein: options.protein ?? null,
    is_deleted: options.isDeleted ? 1 : 0,
    userId: options.ownerId ?? null,
  };
  const names = Object.keys(columns);
  return insertReturningId(
    dataSource,
    `INSERT INTO \`menu\` (${names.map((column) => `\`${column}\``).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
    Object.values(columns),
  );
}
