import 'reflect-metadata';
import { existsSync } from 'fs';
import { resolve } from 'path';
import type { DataSource } from 'typeorm';
import { RestaurantMenuClassificationEntity } from '../src/restaurant/entity/restaurant-menu-classification.entity';
import {
  CLASSIFICATION_UPDATE_COLUMNS,
  ClassificationImportSummary,
  ClassificationRecord,
  parseClassificationRecord,
  toClassificationRow,
} from './kakao-map/menu-classification';
import { forEachJsonLine } from './kakao-map/menu-classification-input';

// restaurant:menu-class:classify가 쓴 JSONL을 restaurant_menu_classification에 적재한다(3hyeonS/menu-ranker#52).
// 파일을 줄 단위로 읽어 1,000줄씩 넣는다(3hyeonS/menu-ranker#41 적재가 EC2 heap 256MB에서 OOM 난 것을 피한다).
//   - ok 줄: menu_key 기준 upsert. 파일 뒤쪽(나중에 쓴) ok가 이긴다.
//   - failed 줄: 그 키가 아직 없을 때만 넣는다(INSERT IGNORE). 이미 있는 ok 값은 덮지 않는다.
//     실패한 키는 "태그 없음"(순위에서 맨 뒤)으로 저장되고, 다음 분류 실행이 다시 시도해 ok로 덮는다.
// 같은 입력으로 다시 실행해도 결과가 같다. 입력에 없는 키는 건드리지 않는다.

const ROW_CHUNK_SIZE = 1_000;

async function writeChunk(
  dataSource: DataSource,
  okRecords: ClassificationRecord[],
  failedRecords: ClassificationRecord[],
): Promise<void> {
  // ok를 먼저 넣고 failed를 IGNORE로 넣으므로, 한 덩어리 안에서 순서가 섞여도 ok가 남는다.
  if (okRecords.length > 0) {
    // manager.upsert()는 갱신만 일어나면 "entity id is not set" 오류가 나므로 QueryBuilder로 쓴다(3hyeonS/menu-ranker#30 참고).
    await dataSource
      .createQueryBuilder()
      .insert()
      .into(RestaurantMenuClassificationEntity)
      .values(okRecords.map(toClassificationRow))
      .orUpdate([...CLASSIFICATION_UPDATE_COLUMNS], ['menu_key'])
      .updateEntity(false)
      .execute();
  }
  if (failedRecords.length > 0) {
    await dataSource
      .createQueryBuilder()
      .insert()
      .into(RestaurantMenuClassificationEntity)
      .values(failedRecords.map(toClassificationRow))
      .orIgnore()
      .updateEntity(false)
      .execute();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const validateOnly = args.includes('--validate-only');
  const paths = args
    .filter((value) => !value.startsWith('--'))
    .map((path) => resolve(process.cwd(), path));
  if (paths.length === 0) {
    throw new Error(
      '사용법: npm run restaurant:menu-class:import -- kakao-map/menu-classification/classifications.jsonl [--validate-only]',
    );
  }
  const missing = paths.filter((path) => !existsSync(path));
  if (missing.length > 0) {
    throw new Error(`입력 파일이 없습니다: ${missing.join(', ')}`);
  }

  // 1. 검증·계획(DB 접근 없음)
  const summary = new ClassificationImportSummary();
  for (const path of paths) {
    await forEachJsonLine(path, (value) => {
      summary.add(value);
    });
  }
  console.log('[MENU_CLASS_IMPORT] plan', {
    fileCount: paths.length,
    ...summary.toJSON(),
    validateOnly,
  });
  if (validateOnly) return;

  // 2. 적재: 같은 파일을 다시 줄 단위로 읽어 덩어리마다 쓴다.
  const { default: dataSource } =
    await import('../src/config/typeorm.datasource');
  await dataSource.initialize();
  try {
    let written = 0;
    let okRecords: ClassificationRecord[] = [];
    let failedRecords: ClassificationRecord[] = [];
    const flush = async () => {
      await writeChunk(dataSource, okRecords, failedRecords);
      written += okRecords.length + failedRecords.length;
      okRecords = [];
      failedRecords = [];
      console.log('[MENU_CLASS_IMPORT] progress', {
        writtenLineCount: written,
      });
    };
    for (const path of paths) {
      await forEachJsonLine(path, async (value) => {
        const record = parseClassificationRecord(value);
        if (!record) return;
        (record.status === 'ok' ? okRecords : failedRecords).push(record);
        if (okRecords.length + failedRecords.length >= ROW_CHUNK_SIZE) {
          await flush();
        }
      });
    }
    if (okRecords.length + failedRecords.length > 0) await flush();
    console.log('[MENU_CLASS_IMPORT] completed', { writtenLineCount: written });
  } finally {
    await dataSource.destroy();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[MENU_CLASS_IMPORT] failed', error);
    process.exitCode = 1;
  });
}
