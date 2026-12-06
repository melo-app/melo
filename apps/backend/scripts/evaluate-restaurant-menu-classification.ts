import 'reflect-metadata';
import 'dotenv/config';
import { HttpService } from '@nestjs/axios';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { HttpGeminiClient } from '../src/gemini/http-gemini.client';
import { arg, assertUntrackedOutput, intArg } from './crawl-common/crawl-cli';
import { costUsd, TokenPrices } from './kakao-map/kakao-menu-nutrition';
import {
  readBrandsFile,
  readKakaoMenus,
} from './kakao-map/kakao-menu-nutrition-input';
import {
  CLASSIFICATION_EVALUATION_CASES,
  ClassificationEvaluationCase,
  ClassificationRecord,
  ClassificationTarget,
  collectKakaoClassificationTargets,
  DEFAULT_CLASSIFICATION_BATCH_SIZE,
  DEFAULT_CLASSIFICATION_MODEL,
  estimateClassificationRun,
  evaluationCaseTarget,
  parseClassificationRecord,
  summarizeClassificationEvaluation,
} from './kakao-map/menu-classification';
import {
  brandsOfMenus,
  forEachJsonLine,
  readBrandMenusCsv,
} from './kakao-map/menu-classification-input';
import { MenuClassifier } from './kakao-map/menu-classifier';

// 시범 평가(3hyeonS/menu-ranker#52 할 일 3). Gemini를 부르므로 허락 후 메인 체크아웃에서 실행한다.
//   cases:  제안서 9장 점수표 예시 + 3장 분류 예(CLASSIFICATION_EVALUATION_CASES)를 기대 점수와 비교한다.
//   sample: 구 폴더를 넘기면 매장 수 상위 실제 개인 식당 키 --sample개를 매겨 사람이 볼 표로 남긴다(정답 없음).
// 예측은 JSONL로 남기고 다시 실행하면 이미 매긴 것은 건너뛴다(같은 출력 파일일 때).

const DEFAULT_OUTPUT = 'kakao-map/menu-classification/evaluation.jsonl';
const DEFAULT_PRICES: TokenPrices = { input: 0.1, output: 0.4 };

// 예시는 배열 위치가 아니라 menu_key + 입력(이름·카테고리)으로 찾는다. 예시를 추가·삭제·수정해도 이전 결과가 엉뚱한 예시와 섞이지 않는다.
type EvaluationLine = { set: 'case' | 'sample'; record: ClassificationRecord };

function sameInput(
  record: ClassificationRecord,
  target: ClassificationTarget,
): boolean {
  return (
    record.menuKey === target.key &&
    record.sampleName === target.sampleName &&
    record.restaurantCategory === target.restaurantCategory
  );
}

function numberArg(name: string, fallback: number, min: number, max: number) {
  const raw = arg(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`--${name}는 ${min}~${max} 사이 숫자여야 합니다: ${raw}`);
  }
  return value;
}

async function readLines(path: string): Promise<EvaluationLine[]> {
  const lines: EvaluationLine[] = [];
  if (!existsSync(path)) return lines;
  await forEachJsonLine(path, (value) => {
    const line = value as EvaluationLine;
    if (
      (line?.set === 'case' || line?.set === 'sample') &&
      parseClassificationRecord(line.record)
    ) {
      lines.push(line);
    }
  });
  return lines;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const dirs = args
    .filter((value) => !value.startsWith('--'))
    .map((path) => resolve(process.cwd(), path));
  const outputPath = resolve(process.cwd(), arg('output') ?? DEFAULT_OUTPUT);
  const summaryPath = resolve(
    process.cwd(),
    arg('summary-output') ??
      outputPath.replace(/\.jsonl$/, '') + '-summary.json',
  );
  const sample = intArg('sample', 200, 0);
  const batchSize = intArg(
    'batch-size',
    DEFAULT_CLASSIFICATION_BATCH_SIZE,
    1,
    50,
  );
  const concurrency = intArg('concurrency', 3, 1, 50);
  const rpm = intArg('rpm', 300, 1, 10_000);
  const maxRetries = intArg('max-retries', 3, 0, 10);
  const timeoutMs = intArg('timeout-ms', 60_000, 1_000, 300_000);
  const model = arg('model') ?? DEFAULT_CLASSIFICATION_MODEL;
  const prices: TokenPrices = {
    input: numberArg('input-price', DEFAULT_PRICES.input, 0, 100),
    output: numberArg('output-price', DEFAULT_PRICES.output, 0, 100),
  };
  if (!dryRun) {
    mkdirSync(dirname(outputPath), { recursive: true });
    mkdirSync(dirname(summaryPath), { recursive: true });
    assertUntrackedOutput(outputPath, DEFAULT_OUTPUT);
    assertUntrackedOutput(summaryPath, DEFAULT_OUTPUT);
  }

  const caseTargets = CLASSIFICATION_EVALUATION_CASES.map((testCase) =>
    evaluationCaseTarget(testCase),
  );
  let sampleTargets: ClassificationTarget[] = [];
  if (dirs.length > 0 && sample > 0) {
    const brandsFile = arg('brands-file');
    const referencesPath = arg('references');
    if (!brandsFile && !referencesPath) {
      throw new Error(
        '실제 메뉴 표본을 뽑으려면 --brands-file 또는 --references가 필요합니다.',
      );
    }
    const brands = brandsFile
      ? readBrandsFile(resolve(process.cwd(), brandsFile))
      : brandsOfMenus(
          readBrandMenusCsv(resolve(process.cwd(), referencesPath)),
        );
    const kakao = readKakaoMenus(dirs, brands);
    const caseKeys = new Set(caseTargets.map((target) => target.key));
    sampleTargets = collectKakaoClassificationTargets(
      kakao.independentRows,
      kakao.categoryByPlaceId,
    )
      .targets.filter((target) => !caseKeys.has(target.key))
      .slice(0, sample);
  }

  const existing = await readLines(outputPath);
  // 같은 예시·표본은 나중 ok 레코드를 쓴다(ok가 없으면 마지막 실패).
  const latestCase = new Map<string, ClassificationRecord>();
  const latestSample = new Map<string, ClassificationRecord>();
  const remember = (line: EvaluationLine) => {
    const latest = line.set === 'case' ? latestCase : latestSample;
    const current = latest.get(line.record.menuKey);
    if (line.record.status === 'ok' || current?.status !== 'ok') {
      latest.set(line.record.menuKey, line.record);
    }
  };
  existing.forEach(remember);
  const doneCases = new Set(
    caseTargets
      .filter((target) => {
        const record = latestCase.get(target.key);
        return record?.status === 'ok' && sameInput(record, target);
      })
      .map((target) => target.key),
  );
  const doneSamples = new Set(
    existing.flatMap((line) =>
      line.set === 'sample' && line.record.status === 'ok'
        ? [line.record.menuKey]
        : [],
    ),
  );
  const caseKeySet = new Set(caseTargets.map((target) => target.key));
  const pending = [
    ...caseTargets.filter((target) => !doneCases.has(target.key)),
    ...sampleTargets.filter((target) => !doneSamples.has(target.key)),
  ];
  console.log('[MENU_CLASS_EVALUATE] input', {
    caseCount: caseTargets.length,
    sampleCount: sampleTargets.length,
    pendingCount: pending.length,
  });
  if (dryRun) {
    console.log('[MENU_CLASS_EVALUATE] dry-run estimate', {
      model,
      ...estimateClassificationRun(pending, {
        batchSize,
        concurrency,
        rpm,
        prices,
      }),
    });
    return;
  }

  if (pending.length > 0) {
    if (!process.env.GEMINI_API_KEY) {
      throw new Error('GEMINI_API_KEY가 필요합니다.');
    }
    const classifier = new MenuClassifier({
      client: new HttpGeminiClient(new HttpService()),
      model,
      batchSize,
      concurrency,
      minRequestIntervalMs: Math.ceil(60_000 / rpm),
      maxRetries,
      retryBaseDelayMs: 2_000,
      timeoutMs,
      onRecord: (record) => {
        const line: EvaluationLine = {
          set: caseKeySet.has(record.menuKey) ? 'case' : 'sample',
          record,
        };
        appendFileSync(outputPath, `${JSON.stringify(line)}\n`, 'utf8');
        remember(line);
      },
    });
    const stats = await classifier.run(pending);
    console.log('[MENU_CLASS_EVALUATE] run', {
      ...stats,
      costUsd:
        Math.round(
          costUsd(stats.inputTokens, stats.outputTokens, prices) * 1000,
        ) / 1000,
    });
    if (stats.stopped) {
      console.error(
        `[MENU_CLASS_EVALUATE] stopped: HTTP ${stats.stopped.status} ${stats.stopped.message}`,
      );
      process.exitCode = 2;
    }
  }

  // 지금 예시 목록에 있고 입력이 같은 결과만 채점한다. 표본도 이번에 뽑은 것만 요약한다.
  const caseRows = CLASSIFICATION_EVALUATION_CASES.flatMap(
    (testCase, index) => {
      const record = latestCase.get(caseTargets[index].key);
      return record && sameInput(record, caseTargets[index])
        ? [{ testCase: testCase as ClassificationEvaluationCase, record }]
        : [];
    },
  );
  const sampleRecords = (
    sampleTargets.length > 0
      ? sampleTargets.map((target) => latestSample.get(target.key))
      : [...latestSample.values()]
  ).filter((record): record is ClassificationRecord => record != null);
  const records = [...caseRows.map((row) => row.record), ...sampleRecords];
  const tokens = records.reduce(
    (sum, record) => ({
      input: sum.input + record.inputTokens,
      output: sum.output + record.outputTokens,
    }),
    { input: 0, output: 0 },
  );
  const summary = {
    model,
    cases: summarizeClassificationEvaluation(caseRows),
    samples: sampleRecords.map((record) => ({
      sampleName: record.sampleName,
      restaurantCategory: record.restaurantCategory,
      side: record.side,
      portion: record.portion,
      status: record.status,
      menuClass: record.menuClass,
      menuType: record.menuType,
      protein: record.proteinScore,
      balance: record.balanceScore,
      lightness: record.lightnessScore,
      basis: record.tagBasis,
    })),
    // 메뉴당 실제 토큰(형식 재질문 포함). 전체 실행 비용을 이 값으로 다시 계산한다.
    tokensPerMenu: records.length
      ? {
          input: Math.round(tokens.input / records.length),
          output: Math.round(tokens.output / records.length),
          costUsd:
            costUsd(tokens.input, tokens.output, prices) / records.length,
        }
      : null,
  };
  writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  console.log('[MENU_CLASS_EVALUATE] summary', {
    ...summary.cases,
    mismatches: summary.cases.mismatches.length,
    sampleCount: summary.samples.length,
    tokensPerMenu: summary.tokensPerMenu,
    summaryPath,
  });
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[MENU_CLASS_EVALUATE] failed', error);
    process.exitCode = 1;
  });
}
