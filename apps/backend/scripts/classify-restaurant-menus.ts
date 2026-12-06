import 'reflect-metadata';
import 'dotenv/config';
import { HttpService } from '@nestjs/axios';
import { appendFileSync, existsSync, mkdirSync } from 'fs';
import { dirname, resolve } from 'path';
import { HttpGeminiClient } from '../src/gemini/http-gemini.client';
import { arg, assertUntrackedOutput, intArg } from './crawl-common/crawl-cli';
import { costUsd, TokenPrices } from './kakao-map/kakao-menu-nutrition';
import {
  readBrandsFile,
  readKakaoMenus,
} from './kakao-map/kakao-menu-nutrition-input';
import {
  ClassificationRecord,
  ClassificationTarget,
  collectBrandClassificationTargets,
  collectKakaoClassificationTargets,
  DEFAULT_CLASSIFICATION_BATCH_SIZE,
  DEFAULT_CLASSIFICATION_MODEL,
  estimateClassificationRun,
  parseClassificationRecord,
} from './kakao-map/menu-classification';
import {
  brandsOfMenus,
  forEachJsonLine,
  readBrandMenusCsv,
  readBrandMenusFromDatabase,
} from './kakao-map/menu-classification-input';
import { MenuClassifier } from './kakao-map/menu-classifier';

// 식당 메뉴 분류·AI 태그(3hyeonS/menu-ranker#52)를 JSONL로 쓴다. DB에는 쓰지 않는다(적재는 restaurant:menu-class:import).
//   대상: 카카오 구 폴더의 개인 식당 메뉴(3hyeonS/menu-ranker#41 정규화 이름 + 양 표기 등급 + 식당 쪽 단위) + 브랜드 메뉴(--brand-menus)
//   순서: 브랜드 메뉴 → 개인 식당 키(매장 수 많은 순). --limit은 이 순서의 앞에서 자르는 누적 상한이다(끝난 키를 빼기 전).
//   재시작: 결과 파일에 status ok로 있는 키는 건너뛴다. 추가 수집분은 같은 명령에 새 폴더를 넣어 다시 실행한다.
//   중지: Gemini가 429·402(·401·403, API 키 오류·결제 미설정 400)를 주면 새 요청을 멈추고 종료 코드 2로 끝난다.

const DEFAULT_OUTPUT = 'kakao-map/menu-classification/classifications.jsonl';
// Standard 가격(2026-10-18 gemini-2.5-flash-lite, 1M 토큰당 USD). 실행 전 현재 단가를 다시 확인한다.
const DEFAULT_PRICES: TokenPrices = { input: 0.1, output: 0.4 };
export const STOPPED_EXIT_CODE = 2;

function numberArg(name: string, fallback: number, min: number, max: number) {
  const raw = arg(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`--${name}는 ${min}~${max} 사이 숫자여야 합니다: ${raw}`);
  }
  return value;
}

function round(value: number, digits = 4): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

async function readDoneKeys(path: string): Promise<Set<string>> {
  const done = new Set<string>();
  if (!existsSync(path)) return done;
  await forEachJsonLine(path, (value) => {
    const record = parseClassificationRecord(value);
    if (record?.status === 'ok') done.add(record.menuKey);
  });
  return done;
}

function countBy<T>(values: readonly T[], pick: (value: T) => string) {
  const result: Record<string, number> = {};
  for (const value of values) {
    const key = pick(value);
    result[key] = (result[key] ?? 0) + 1;
  }
  return result;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const dirs = args
    .filter((value) => !value.startsWith('--'))
    .map((path) => resolve(process.cwd(), path));
  const brandMenus = arg('brand-menus');
  if (dirs.length === 0 && !brandMenus) {
    throw new Error(
      '사용법: npm run restaurant:menu-class:classify -- kakao-map/서울/*/ ... [--brand-menus=brand-nutrition/all-menus.csv|db] [--brands-file=kakao-map/prod-brand-names.txt | --references=brand-nutrition/all-menus.csv] [--limit=N] [--dry-run]',
    );
  }
  const outputPath = resolve(process.cwd(), arg('output') ?? DEFAULT_OUTPUT);
  const limit = intArg('limit', Number.MAX_SAFE_INTEGER, 1);
  const batchSize = intArg(
    'batch-size',
    DEFAULT_CLASSIFICATION_BATCH_SIZE,
    1,
    50,
  );
  const concurrency = intArg('concurrency', 5, 1, 50);
  const rpm = intArg('rpm', 300, 1, 10_000);
  const maxRetries = intArg('max-retries', 3, 0, 10);
  const timeoutMs = intArg('timeout-ms', 60_000, 1_000, 300_000);
  const model = arg('model') ?? DEFAULT_CLASSIFICATION_MODEL;
  const prices: TokenPrices = {
    input: numberArg('input-price', DEFAULT_PRICES.input, 0, 100),
    output: numberArg('output-price', DEFAULT_PRICES.output, 0, 100),
  };
  if (!dryRun) {
    // git check-ignore를 출력 폴더에서 실행하므로 폴더를 먼저 만든다.
    mkdirSync(dirname(outputPath), { recursive: true });
    assertUntrackedOutput(outputPath, DEFAULT_OUTPUT);
  }

  // 1. 브랜드 메뉴
  const brandTargets: ClassificationTarget[] = brandMenus
    ? collectBrandClassificationTargets(
        brandMenus === 'db'
          ? await readBrandMenusFromDatabase()
          : readBrandMenusCsv(resolve(process.cwd(), brandMenus)),
      )
    : [];

  // 2. 개인 식당 메뉴. 브랜드 지점을 가르는 기준은 restaurant:branch-import와 같다(--brands-file 또는 --references의 브랜드명).
  let kakaoTargets: ClassificationTarget[] = [];
  let kakaoInput: Record<string, number> = {};
  if (dirs.length > 0) {
    const brandsFile = arg('brands-file');
    const referencesPath = arg('references');
    if (!brandsFile && !referencesPath) {
      throw new Error(
        '개인 식당을 가르려면 --brands-file=<브랜드명 목록> 또는 --references=<브랜드 메뉴 CSV>가 필요합니다.',
      );
    }
    const brands = brandsFile
      ? readBrandsFile(resolve(process.cwd(), brandsFile))
      : brandsOfMenus(
          readBrandMenusCsv(resolve(process.cwd(), referencesPath)),
        );
    const kakao = readKakaoMenus(dirs, brands);
    const collected = collectKakaoClassificationTargets(
      kakao.independentRows,
      kakao.categoryByPlaceId,
    );
    kakaoTargets = collected.targets;
    kakaoInput = {
      folderCount: dirs.length,
      brandCount: brands.length,
      independentPlaceCount: kakao.independentPlaceCount,
      brandPlaceCount: kakao.brandPlaceCount,
      independentMenuRowCount: collected.rowCount,
      emptyNameRowCount: collected.emptyNameRowCount,
      keyCount: collected.targets.length,
      normalizedNameCount: new Set(
        collected.targets.map((target) => target.menuName),
      ).size,
    };
  }

  const selected = [...brandTargets, ...kakaoTargets].slice(0, limit);
  const done = await readDoneKeys(outputPath);
  const pending = selected.filter((target) => !done.has(target.key));
  console.log('[MENU_CLASS] input', {
    brandMenuKeyCount: brandTargets.length,
    kakao: kakaoInput,
    selectedCount: selected.length,
    alreadyDoneCount: selected.length - pending.length,
    pendingCount: pending.length,
    pendingByScope: countBy(pending, (target) => target.scope),
    pendingBySide: countBy(pending, (target) => target.side),
    pendingByPortion: countBy(pending, (target) => target.portion),
  });

  if (dryRun) {
    console.log('[MENU_CLASS] dry-run estimate', {
      model,
      batchSize,
      concurrency,
      rpm,
      prices,
      ...estimateClassificationRun(pending, {
        batchSize,
        concurrency,
        rpm,
        prices,
      }),
    });
    console.log(
      '[MENU_CLASS] top keys',
      pending.slice(0, 20).map((target) => ({
        scope: target.scope,
        sampleName: target.sampleName,
        portion: target.portion,
        side: target.side,
        restaurantCategory: target.restaurantCategory,
        storeCount: target.storeCount,
      })),
    );
    return;
  }
  if (pending.length === 0) return;
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY가 필요합니다.');
  }

  const write = (record: ClassificationRecord) =>
    appendFileSync(outputPath, `${JSON.stringify(record)}\n`, 'utf8');
  const startedAt = Date.now();
  let lastLogAt = 0;
  const classifier = new MenuClassifier({
    client: new HttpGeminiClient(new HttpService()),
    model,
    batchSize,
    concurrency,
    minRequestIntervalMs: Math.ceil(60_000 / rpm),
    maxRetries,
    retryBaseDelayMs: 2_000,
    timeoutMs,
    onRecord: (record) => write(record),
    onBatchDone: (stats) => {
      if (Date.now() - lastLogAt < 10_000) return;
      lastLogAt = Date.now();
      console.log('[MENU_CLASS] progress', {
        done: stats.doneCount,
        total: stats.targetCount,
        ok: stats.okCount,
        failed: stats.failedCount,
        requests: stats.requestCount,
        costUsd: round(
          costUsd(stats.inputTokens, stats.outputTokens, prices),
          3,
        ),
      });
    },
  });
  const stats = await classifier.run(pending);
  console.log('[MENU_CLASS] completed', {
    ...stats,
    costUsd: round(costUsd(stats.inputTokens, stats.outputTokens, prices), 3),
    elapsedMinutes: round((Date.now() - startedAt) / 60_000, 1),
    outputPath,
  });
  if (stats.stopped) {
    console.error(
      `[MENU_CLASS] stopped: HTTP ${stats.stopped.status} ${stats.stopped.message}\n` +
        '크레딧·지출 한도·호출 한도·API 키를 확인한 뒤 같은 명령을 다시 실행하면 남은 메뉴부터 이어서 처리합니다.',
    );
    process.exitCode = STOPPED_EXIT_CODE;
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[MENU_CLASS] failed', error);
    process.exitCode = 1;
  });
}
