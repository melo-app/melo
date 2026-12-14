import { DataSource } from 'typeorm';

// PostgreSQL에서 menu 쿼리가 인덱스를 쓸 수 있는지 보는 테스트 도구(#95·#98). MySQL 테스트에서는 쓰지 않는다.

// 작은 테이블에서도 인덱스를 쓰게 한다. 남는 선택지가 bitmap scan뿐이라 조건에 맞는 인덱스가 있을 때만 쓰인다.
export const INDEX_ONLY_SETTINGS = [
  'SET LOCAL enable_seqscan = off',
  'SET LOCAL enable_indexscan = off',
  'SET LOCAL enable_indexonlyscan = off',
];

/** 플래너 설정을 이 트랜잭션에만 걸고 쿼리를 돌린다. */
export async function withPostgresSettings<T>(
  dataSource: DataSource,
  settings: string[],
  work: (query: DataSource['query']) => Promise<T>,
): Promise<T> {
  return dataSource.transaction(async (manager) => {
    for (const setting of settings) await manager.query(setting);
    return work((text: string, params?: unknown[]) =>
      manager.query(text, params),
    );
  });
}

/** work가 실행한 menu SELECT를 모아, 인덱스만 쓰게 한 실행 계획을 쿼리마다 하나씩 돌려준다. */
export async function explainMenuQueries(
  dataSource: DataSource,
  work: () => Promise<void>,
): Promise<string[]> {
  const captured: Array<[string, unknown[] | undefined]> = [];
  const spy = jest
    .spyOn(dataSource.logger, 'logQuery')
    .mockImplementation((text: string, params?: unknown[]) => {
      if (text.startsWith('SELECT') && text.includes('"menu" "menu"')) {
        captured.push([text, params]);
      }
    });
  try {
    await work();
  } finally {
    spy.mockRestore();
  }

  return withPostgresSettings(
    dataSource,
    INDEX_ONLY_SETTINGS,
    async (query) => {
      const plans: string[] = [];
      for (const [text, params] of captured) {
        const rows: Array<{ 'QUERY PLAN': string }> = await query(
          `EXPLAIN ${text}`,
          params,
        );
        plans.push(rows.map((row) => row['QUERY PLAN']).join('\n'));
      }
      return plans;
    },
  );
}

/** 조건에 맞는 인덱스가 없으면 Seq Scan이나, 인덱스를 처음부터 끝까지 읽는 Index Scan이 나온다. */
export const MENU_FULL_SCAN =
  /(?:Seq Scan|Index (?:Only )?Scan using \S+) on menu\b/;

/** 계획에 나온 식 인덱스(마이그레이션이 만든 IDX_menu_*_trgm·_lower·_hash) 이름. */
export function expressionIndexesIn(plans: string[]): string[] {
  return [
    ...new Set(plans.join('\n').match(/IDX_menu_\w+_(?:trgm|lower|hash)/g)),
  ].sort();
}
