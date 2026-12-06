// 벡터 검색 ON/OFF 후보 검색 품질 비교(#15). 기존 코드 동작은 바꾸지 않는다.
//
// 같은 입력으로 두 경로의 후보 목록을 만든다.
//   C(자연어 식사 기록·피드백): ChatService.matchGenericMenuCandidatesToFeedbackMenus의 1단계
//     ON  = buildSingleGenericCandidateVectorQuery + 벡터 검색(상위 8개, 브랜드 필터 또는 (식약처_음식) 접두어)
//     OFF = calculateMenuSimilarity 순위(실제 코드는 1등만 씀)
//   D(음식 사진 인식 후보): FoodImageMenuMatcher
//     ON  = buildVectorQuery + 벡터 검색(상위 8개) → 음식 종류 호환 필터
//     OFF = getLocalCandidateGroups(calculateFoodImageCandidateScore 32점 이상 상위 8개 → 같은 필터)
//     (실제 코드처럼 ON 후보가 필터로 모두 빠지면 OFF와 같은 로컬 후보로 대체하고 onFallback에 표시한다)
// ON은 "벡터 검색이 내놓는 후보 목록"만 본다. 실제 C 경로의 MySQL 정확 이름 일치 선행 단계, Gemini rematch,
// rematch 실패 시 브랜드 없이 다시 찾기(여기서는 벡터 결과가 0개일 때만 다시 찾음)는 재현하지 않는다.
// 두 모드에 공통인 다른 후보원(정확 제품명·브랜드·선호·개인·자주 먹은 메뉴)도 넣지 않는다.
// 기존 private 함수는 프로토타입에서 그대로 불러 쓴다(로직 복사 없음). MySQL·Gemini 생성은 부르지 않고,
// 메뉴 목록은 로컬 PostgreSQL menu_vector_index(공용·미삭제)에서 읽어 두 모드가 같은 메뉴 집합을 본다.
//
// 사용법(apps/backend에서):
//   DOTENV_CONFIG_PATH=<VECTOR_DB_*·GEMINI_API_KEY가 든 .env> \
//     npx ts-node --transpile-only scripts/vector-eval/compare-vector-search.ts run --out <디렉터리>
//       임베딩 캐시(<out>/embeddings.json)에 없는 쿼리가 있으면 개수만 출력하고 멈춘다.
//       --allow-embedding-calls 를 붙여야 Gemini 임베딩 API를 부른다(사용자 허락 후).
//   npx ts-node --transpile-only scripts/vector-eval/compare-vector-search.ts aggregate --out <디렉터리> --labels <labels.json>
//       판정 페이지(<out>/judge.html)에서 내보낸 판정으로 지표·결과표를 만든다(외부 호출 없음).
import 'dotenv/config';
import { HttpService } from '@nestjs/axios';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { DataSource } from 'typeorm';
import { ChatService } from '../../src/chat/chat.service';
import { FoodImageMenuMatcher } from '../../src/food-image/food-image-menu-matcher';
import { calculateFoodImageCandidateScore } from '../../src/utils/food-image-recognition.util';
import { EmbeddingService } from '../../src/vector/embedding.service';
import {
  MenuVectorSearchOptions,
  MenuVectorService,
} from '../../src/vector/menu-vector.service';
import { createVectorDataSourceOptions } from '../../src/vector/vector-db-options';

type Sample = {
  id: string;
  group: string;
  name: string;
  brand: string | null;
};

type PoolMenu = {
  id: number;
  name: string;
  brand: string | null;
  category: string | null;
  weight: number | null;
  unit: number | null;
  ownerUserId: number | null;
};

type RankedCandidate = { menuId: number; score: number | null };

type PathResult = {
  onQuery: string;
  onOptions: Omit<MenuVectorSearchOptions, 'userId'>;
  // score: ON은 코사인 거리(작을수록 가까움), OFF는 유사도 점수(클수록 가까움)
  on: RankedCandidate[];
  off: RankedCandidate[];
  // ON 후보가 모두 걸러져 실제 코드처럼 로컬 후보로 대체했는지(D만)
  onFallback?: boolean;
};

type EmbeddingCache = {
  model: string;
  dimension: number;
  embeddings: Record<string, number[]>;
};

type SampleResult = Sample & { C: PathResult; D: PathResult };

type Results = {
  generatedAt: string;
  topK: number;
  poolSize: number;
  poolEmbeddedAt: { min: string | null; max: string | null };
  samples: SampleResult[];
  menus: Record<
    string,
    { name: string; brand: string | null; category: string | null }
  >;
};

type Label = 'correct' | 'similar' | 'wrong';
type Labels = Record<string, Label>; // `${sampleId}:${menuId}`

// 판정·집계에 쓰는 상위 개수. 실제 경로는 8개를 쓰지만 판정 부담을 줄이려고 5개만 본다(#15 결정).
const TOP_K = 5;
const DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX = '(식약처_음식)';
const EVAL_USER_ID = 0;

const parseArgs = (argv: string[]) => {
  const [command, ...rest] = argv;
  const flags = new Map<string, string | true>();

  for (let index = 0; index < rest.length; index += 1) {
    const key = rest[index];

    if (!key.startsWith('--')) {
      throw new Error(`알 수 없는 인자: ${key}`);
    }

    const next = rest[index + 1];

    if (next === undefined || next.startsWith('--')) {
      flags.set(key.slice(2), true);
    } else {
      flags.set(key.slice(2), next);
      index += 1;
    }
  }

  const getString = (name: string, fallback?: string): string => {
    const value = flags.get(name);

    if (typeof value === 'string') {
      return value;
    }

    if (fallback !== undefined) {
      return fallback;
    }

    throw new Error(`--${name} 값이 필요합니다`);
  };

  return { command, flags, getString };
};

const readJson = <T>(path: string): T =>
  JSON.parse(readFileSync(path, 'utf8')) as T;

const writeJson = (path: string, value: unknown): void => {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

// findMatchedMenuBrands는 MySQL에서 브랜드 목록을 읽는다. 같은 메뉴 집합(로컬 PostgreSQL)의
// 브랜드 목록을 돌려주는 가짜 QueryBuilder를 넣어, 브랜드 판정 로직은 원본 그대로 돌린다.
const createBrandRepositoryStub = (brands: string[]) => {
  const builder: unknown = new Proxy(
    {},
    {
      get: (_target, property) =>
        property === 'getRawMany'
          ? async () => brands.map((brand) => ({ brand }))
          : () => builder,
    },
  );

  return { createQueryBuilder: () => builder };
};

const buildMealRecordIntent = (chat: any, sample: Sample) => ({
  // parseMealRecordFromChatText가 만드는 intent와 같은 모양(후보 1개 기준)
  normalized_request: [sample.brand, sample.name].filter(Boolean).join(' '),
  meal_time: null,
  desired_brand: sample.brand,
  desired_category: null,
  nutrition_focus: [],
  amount_preference: null,
  keywords: [sample.name],
  include: chat.emptyIntentConditionGroup(),
  exclude: chat.emptyIntentConditionGroup(),
  nutrition_constraints: chat.emptyNutritionConstraints(),
});

const buildPrediction = (sample: Sample) => ({
  foodName: sample.name,
  productName: null,
  brand: sample.brand,
  confidence: null,
  estimatedQuantity: null,
  quantityConfidence: null,
});

const run = async (
  outDir: string,
  samplesPath: string,
  allowEmbeddingCalls: boolean,
): Promise<void> => {
  const samples = readJson<Sample[]>(samplesPath);
  const vectorDataSource = new DataSource(createVectorDataSourceOptions());
  const embeddingService = new EmbeddingService(new HttpService());
  const menuVectorService = new MenuVectorService(
    vectorDataSource,
    embeddingService,
  );
  const chat: any = Object.create(ChatService.prototype);
  const matcher: any = Object.create(FoodImageMenuMatcher.prototype);

  mkdirSync(outDir, { recursive: true });
  await vectorDataSource.initialize();

  try {
    const poolRows: Array<{
      id: number | string;
      name: string;
      brand: string | null;
      category: string | null;
    }> = await vectorDataSource.query(
      `
      SELECT menu_id AS id, name, brand, category
      FROM menu_vector_index
      WHERE owner_user_id IS NULL AND is_deleted = 0
      ORDER BY menu_id ASC
      `,
    );
    const [embeddedAt] = await vectorDataSource.query(
      `
      SELECT min(embedded_at) AS min, max(embedded_at) AS max
      FROM menu_vector_index
      WHERE owner_user_id IS NULL AND is_deleted = 0
      `,
    );
    const pool: PoolMenu[] = poolRows.map((row) => ({
      id: Number(row.id),
      name: row.name,
      brand: row.brand,
      category: row.category,
      weight: null,
      unit: null,
      ownerUserId: null,
    }));
    const poolById = new Map(pool.map((menu) => [menu.id, menu]));
    const poolBrands = Array.from(
      new Set(
        pool
          .map((menu) => menu.brand)
          .filter((brand): brand is string => !!brand && brand.trim() !== ''),
      ),
    );

    chat.menuRepository = createBrandRepositoryStub(poolBrands);
    console.log('[VECTOR_EVAL] pool loaded', {
      poolSize: pool.length,
      brandCount: poolBrands.length,
    });

    // 1. 경로별 쿼리·검색 조건을 원본 함수로 만든다.
    const plans = await Promise.all(
      samples.map(async (sample) => {
        const candidate = {
          name: sample.name,
          originalName: null,
          brand: sample.brand,
          category: null,
        };
        const intent = buildMealRecordIntent(chat, sample);
        const supportedBrandKeys: Set<string> =
          await chat.getSupportedGenericCandidateBrandKeys(EVAL_USER_ID, [
            candidate,
          ]);
        const brandFilters: string[] | null = chat.hasBrandIntent(intent)
          ? chat.getGenericCandidateVectorBrands(candidate, supportedBrandKeys)
          : null;
        const shouldUseDefaultScope =
          !chat.hasBrandIntent(intent) ||
          chat.shouldUseDefaultGenericCandidateMenuScope(
            candidate,
            supportedBrandKeys,
          );
        const cOptions: Omit<MenuVectorSearchOptions, 'userId'> = {
          limit: chat.getGeminiGenericMenuPerCandidateLimit(),
          brands: brandFilters,
          category: null,
          namePrefix: shouldUseDefaultScope
            ? DEFAULT_RECOMMENDATION_MENU_NAME_PREFIX
            : null,
          maxCalories: intent.nutrition_constraints.max_calories,
          minProtein: intent.nutrition_constraints.min_protein,
        };
        const prediction = buildPrediction(sample);
        const dOptions: Omit<MenuVectorSearchOptions, 'userId'> = {
          limit: matcher.getPerFoodCandidateLimit(),
        };

        return {
          sample,
          candidate,
          prediction,
          cQuery: chat.buildSingleGenericCandidateVectorQuery(
            candidate,
            intent,
          ) as string,
          cOptions,
          dQuery: matcher.buildVectorQuery(prediction) as string,
          dOptions,
        };
      }),
    );

    // 2. 임베딩 캐시. 없는 쿼리는 허락 플래그가 있을 때만 Gemini로 만든다.
    //    캐시는 임베딩 모델·차원을 함께 기록하고, 지금 설정과 다르면 쓰지 않는다(색인과 다른 모델이 섞이지 않게).
    const cachePath = resolve(outDir, 'embeddings.json');
    const model = process.env.GEMINI_EMBEDDING_MODEL ?? 'gemini-embedding-001';
    const dimension = Number(process.env.VECTOR_EMBEDDING_DIMENSION ?? 768);
    const cacheFile: EmbeddingCache = existsSync(cachePath)
      ? readJson<EmbeddingCache>(cachePath)
      : { model, dimension, embeddings: {} };

    if (cacheFile.model !== model || cacheFile.dimension !== dimension) {
      throw new Error(
        `임베딩 캐시(${cacheFile.model}, ${cacheFile.dimension}차원)가 지금 설정(${model}, ${dimension}차원)과 다르다. 다른 --out을 쓰거나 캐시를 지운다.`,
      );
    }

    const cache = cacheFile.embeddings;
    const queries = Array.from(
      new Set(plans.flatMap((plan) => [plan.cQuery, plan.dQuery])),
    );
    const missing = queries.filter((query) => !cache[query]);

    writeJson(
      resolve(outDir, 'queries.json'),
      plans.map((plan) => ({
        id: plan.sample.id,
        C: { query: plan.cQuery, options: plan.cOptions },
        D: { query: plan.dQuery, options: plan.dOptions },
      })),
    );
    console.log('[VECTOR_EVAL] queries', {
      total: queries.length,
      cached: queries.length - missing.length,
      missing: missing.length,
    });

    if (missing.length > 0 && !allowEmbeddingCalls) {
      console.log(
        `[VECTOR_EVAL] 임베딩이 없는 쿼리 ${missing.length}개. Gemini 임베딩 API를 부르려면 --allow-embedding-calls 를 붙인다(사용자 허락 후). 쿼리 목록: ${resolve(outDir, 'queries.json')}`,
      );
      return;
    }

    for (const [index, query] of missing.entries()) {
      cache[query] = await embeddingService.embedText(query);
      writeJson(cachePath, cacheFile);
      console.log('[VECTOR_EVAL] embedded', {
        done: index + 1,
        total: missing.length,
      });
    }

    // 3. ON(벡터)·OFF(문자열 유사도) 후보를 만든다.
    const searchOn = async (
      query: string,
      options: Omit<MenuVectorSearchOptions, 'userId'>,
    ) =>
      await menuVectorService.searchMenusByEmbedding(cache[query], {
        ...options,
        userId: EVAL_USER_ID,
      });
    const sampleResults: SampleResult[] = [];

    for (const plan of plans) {
      // C ON: 브랜드 필터로 아무것도 안 나오면 실제 코드처럼 브랜드 없이 한 번 더 찾는다.
      let cVector = await searchOn(plan.cQuery, plan.cOptions);

      if (cVector.length === 0 && plan.cOptions.brands?.length) {
        cVector = await searchOn(plan.cQuery, {
          ...plan.cOptions,
          brands: null,
        });
      }

      const searchName: string | undefined =
        chat.getGenericCandidateSearchNames(plan.candidate)[0];
      const cOff: RankedCandidate[] = searchName
        ? pool
            .map((menu) => ({
              menuId: menu.id,
              score: chat.calculateMenuSimilarity(searchName, menu) as number,
            }))
            .sort((left, right) => right.score - left.score)
            .slice(0, TOP_K)
        : [];

      const dVector = await searchOn(plan.dQuery, plan.dOptions);
      const dDistance = new Map(
        dVector.map((result) => [result.menuId, result.distance]),
      );
      const dOnMenus: PoolMenu[] = matcher
        .mergeCandidatesById(
          dVector
            .map((result) => poolById.get(result.menuId))
            .filter((menu): menu is PoolMenu => !!menu),
        )
        .filter((menu: PoolMenu) =>
          matcher.isDishTypeCompatible(plan.prediction.foodName, menu),
        );
      const [dLocalGroup] = matcher.getLocalCandidateGroups(
        [{ prediction: plan.prediction, index: 0 }],
        pool,
      );
      const dOffMenus: PoolMenu[] = dLocalGroup?.candidates ?? [];
      const dOff: RankedCandidate[] = dOffMenus.slice(0, TOP_K).map((menu) => ({
        menuId: menu.id,
        score: calculateFoodImageCandidateScore(
          plan.prediction.foodName,
          menu,
          plan.prediction.brand,
          null,
        ),
      }));
      // buildCandidateGroups는 벡터 그룹이 빈 음식을 로컬 후보로 채운다. ON도 그렇게 둔다.
      const dOnFallback = dOnMenus.length === 0;
      const dOn: RankedCandidate[] = dOnFallback
        ? dOff
        : dOnMenus.slice(0, TOP_K).map((menu) => ({
            menuId: menu.id,
            score: dDistance.get(menu.id) ?? null,
          }));

      sampleResults.push({
        ...plan.sample,
        C: {
          onQuery: plan.cQuery,
          onOptions: plan.cOptions,
          on: cVector
            .slice(0, TOP_K)
            .map((result) => ({ menuId: result.menuId, score: result.distance })),
          off: cOff,
        },
        D: {
          onQuery: plan.dQuery,
          onOptions: plan.dOptions,
          on: dOn,
          off: dOff,
          onFallback: dOnFallback,
        },
      });
    }

    const usedMenuIds = new Set(
      sampleResults.flatMap((result) =>
        [result.C.on, result.C.off, result.D.on, result.D.off].flatMap(
          (list) => list.map((item) => item.menuId),
        ),
      ),
    );
    const results: Results = {
      generatedAt: new Date().toISOString(),
      topK: TOP_K,
      poolSize: pool.length,
      poolEmbeddedAt: {
        min: embeddedAt?.min ? new Date(embeddedAt.min).toISOString() : null,
        max: embeddedAt?.max ? new Date(embeddedAt.max).toISOString() : null,
      },
      samples: sampleResults,
      menus: Object.fromEntries(
        Array.from(usedMenuIds).map((menuId) => {
          const menu = poolById.get(menuId);

          return [
            String(menuId),
            {
              name: menu?.name ?? '(메뉴 없음)',
              brand: menu?.brand ?? null,
              category: menu?.category ?? null,
            },
          ];
        }),
      ),
    };

    writeJson(resolve(outDir, 'results.json'), results);
    writeFileSync(resolve(outDir, 'judge.html'), buildJudgeHtml(results));
    console.log('[VECTOR_EVAL] completed', {
      results: resolve(outDir, 'results.json'),
      judge: resolve(outDir, 'judge.html'),
      judgeItemCount: buildJudgeItems(results).length,
    });
  } finally {
    await vectorDataSource.destroy();
  }
};

// 판정 순서를 섞되 다시 만들어도 같게 하려고 문자열 해시로 정렬한다.
const stableHash = (value: string): number => {
  let hash = 2166136261;

  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return hash >>> 0;
};

const buildJudgeItems = (results: Results) =>
  results.samples.flatMap((sample) => {
    const menuIds = Array.from(
      new Set(
        [sample.C.on, sample.C.off, sample.D.on, sample.D.off].flatMap((list) =>
          list.map((item) => item.menuId),
        ),
      ),
    ).sort(
      (left, right) =>
        stableHash(`${sample.id}:${left}`) - stableHash(`${sample.id}:${right}`),
    );

    return menuIds.map((menuId) => ({
      key: `${sample.id}:${menuId}`,
      sampleId: sample.id,
      input: sample.brand ? `${sample.name} (브랜드: ${sample.brand})` : sample.name,
      ...results.menus[String(menuId)],
    }));
  });

// 모드·순위를 가린 판정 페이지. 판정은 브라우저 localStorage에 저장되고 JSON으로 내보낸다.
const buildJudgeHtml = (results: Results): string => {
  const items = buildJudgeItems(results);
  const data = JSON.stringify(items).replace(/</g, '\\u003c');
  // 판정 대상이 다른 실행의 판정이 섞이지 않도록 저장 키에 대상 목록 해시를 붙인다(같은 대상이면 같은 키).
  const storageKey = `melo-vector-eval-labels-${stableHash(
    items.map((item) => item.key).join('|'),
  ).toString(16)}`;

  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<title>벡터 검색 비교 판정 (#15)</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; color: #1f2328; }
  header { position: sticky; top: 0; background: #fff; border-bottom: 1px solid #d0d7de; padding: 12px 20px; display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
  main { padding: 12px 20px 80px; max-width: 980px; }
  h2 { font-size: 16px; margin: 28px 0 8px; }
  .row { display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; padding: 6px 10px; border-radius: 6px; border: 1px solid transparent; }
  .row.focus { border-color: #0969da; background: #f6f8fa; }
  .name { font-size: 15px; }
  .meta { font-size: 12px; color: #59636e; }
  button { font: inherit; padding: 4px 10px; border: 1px solid #d0d7de; border-radius: 6px; background: #fff; cursor: pointer; }
  button.on[data-label="correct"] { background: #1a7f37; color: #fff; border-color: #1a7f37; }
  button.on[data-label="similar"] { background: #9a6700; color: #fff; border-color: #9a6700; }
  button.on[data-label="wrong"] { background: #cf222e; color: #fff; border-color: #cf222e; }
  .help { font-size: 13px; color: #59636e; }
</style>
</head>
<body>
<header>
  <strong>벡터 검색 비교 판정</strong>
  <span id="progress"></span>
  <button id="export">판정 내보내기(JSON)</button>
  <label class="help">불러오기 <input type="file" id="import" accept="application/json"></label>
  <span class="help">1 맞음 · 2 비슷함 · 3 틀림 · ↑↓ 이동. 입력한 음식으로 기록해도 되는 메뉴면 맞음, 같은 종류지만 다른 메뉴면 비슷함.</span>
</header>
<main id="list"></main>
<script>
const ITEMS = ${data};
const STORAGE_KEY = '${storageKey}';
const LABEL_TEXT = { correct: '맞음', similar: '비슷함', wrong: '틀림' };
let labels = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
let focus = ITEMS.findIndex((item) => !labels[item.key]);
if (focus < 0) focus = 0;
const list = document.getElementById('list');
const rows = [];
let lastSample = null;
ITEMS.forEach((item, index) => {
  if (item.sampleId !== lastSample) {
    const heading = document.createElement('h2');
    heading.textContent = '입력: ' + item.input;
    list.appendChild(heading);
    lastSample = item.sampleId;
  }
  const row = document.createElement('div');
  row.className = 'row';
  const text = document.createElement('div');
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = item.name;
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = [item.brand, item.category].filter(Boolean).join(' · ');
  text.append(name, meta);
  const buttons = document.createElement('div');
  Object.keys(LABEL_TEXT).forEach((label) => {
    const button = document.createElement('button');
    button.dataset.label = label;
    button.textContent = LABEL_TEXT[label];
    button.addEventListener('click', () => { setLabel(index, label); });
    buttons.appendChild(button);
  });
  row.append(text, buttons);
  row.addEventListener('click', () => { focus = index; render(); });
  list.appendChild(row);
  rows.push(row);
});
function setLabel(index, label) {
  labels[ITEMS[index].key] = label;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(labels));
  focus = Math.min(index + 1, ITEMS.length - 1);
  render(true);
}
function render(scroll) {
  rows.forEach((row, index) => {
    row.classList.toggle('focus', index === focus);
    row.querySelectorAll('button').forEach((button) => {
      button.classList.toggle('on', labels[ITEMS[index].key] === button.dataset.label);
    });
  });
  const done = ITEMS.filter((item) => labels[item.key]).length;
  document.getElementById('progress').textContent = done + ' / ' + ITEMS.length;
  if (scroll) rows[focus].scrollIntoView({ block: 'center' });
}
document.addEventListener('keydown', (event) => {
  if (event.target.tagName === 'INPUT') return;
  if (event.key === '1') setLabel(focus, 'correct');
  else if (event.key === '2') setLabel(focus, 'similar');
  else if (event.key === '3') setLabel(focus, 'wrong');
  else if (event.key === 'ArrowDown') { focus = Math.min(focus + 1, ITEMS.length - 1); render(true); }
  else if (event.key === 'ArrowUp') { focus = Math.max(focus - 1, 0); render(true); }
  else return;
  event.preventDefault();
});
document.getElementById('export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(labels, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'labels.json';
  link.click();
});
document.getElementById('import').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  // 덮어쓰지 않고 합친다(파일 값 우선). 이 판정 대상에 없는 키는 버린다.
  const imported = JSON.parse(await file.text());
  const validKeys = new Set(ITEMS.map((item) => item.key));
  Object.keys(imported).forEach((key) => { if (validKeys.has(key)) labels[key] = imported[key]; });
  localStorage.setItem(STORAGE_KEY, JSON.stringify(labels));
  render();
});
render(true);
</script>
</body>
</html>
`;
};

const MARK: Record<Label, string> = {
  correct: '✅',
  similar: '🟡',
  wrong: '❌',
};

const aggregate = (outDir: string, labelsPath: string): void => {
  const results = readJson<Results>(resolve(outDir, 'results.json'));
  const labels = readJson<Labels>(labelsPath);
  const missing = buildJudgeItems(results).filter((item) => !labels[item.key]);

  if (missing.length > 0) {
    console.warn(
      `[VECTOR_EVAL] 판정이 없는 후보 ${missing.length}개(틀림으로 세지 않고 미판정으로 둔다)`,
    );
  }

  const labelOf = (sampleId: string, menuId: number): Label | undefined =>
    labels[`${sampleId}:${menuId}`];
  const hit = (
    sample: SampleResult,
    list: RankedCandidate[],
    n: number,
    accepted: Label[],
  ) =>
    list
      .slice(0, n)
      .some((item) =>
        accepted.includes(labelOf(sample.id, item.menuId) as Label),
      );
  const groups = ['all', ...new Set(results.samples.map((sample) => sample.group))];
  const lines: string[] = [];
  const percent = (count: number, total: number) =>
    total === 0 ? '-' : `${((count / total) * 100).toFixed(1)}% (${count}/${total})`;

  lines.push('# 벡터 검색 ON/OFF 후보 비교 결과 (#15)');
  lines.push('');
  lines.push(
    `- 생성: ${results.generatedAt}, 메뉴 ${results.poolSize}건(색인 ${results.poolEmbeddedAt.min} ~ ${results.poolEmbeddedAt.max}), 상위 ${results.topK}개, 표본 ${results.samples.length}개, 미판정 ${missing.length}개`,
  );
  lines.push('- 지표: 입력 중 상위 N개 안에 판정 후보가 있는 비율. ✅ 맞음 / 🟡 비슷함 / ❌ 틀림');
  lines.push('');

  const k = results.topK;

  for (const path of ['C', 'D'] as const) {
    const fallbackInputs = results.samples
      .filter((sample) => sample[path].onFallback)
      .map((sample) => sample.name);

    lines.push(`## 경로 ${path}`);
    lines.push('');

    if (fallbackInputs.length > 0) {
      lines.push(
        `- ON 후보가 모두 걸러져 로컬 후보로 대체된 입력(실제 코드와 같음): ${fallbackInputs.join(', ')}`,
      );
      lines.push('');
    }

    lines.push(
      `| 그룹 | ON 맞음@1 | OFF 맞음@1 | ON 맞음@${k} | OFF 맞음@${k} | ON 맞음·비슷함@${k} | OFF 맞음·비슷함@${k} |`,
    );
    lines.push('|---|---|---|---|---|---|---|');

    for (const group of groups) {
      const target = results.samples.filter(
        (sample) => group === 'all' || sample.group === group,
      );
      const count = (mode: 'on' | 'off', n: number, accepted: Label[]) =>
        target.filter((sample) => hit(sample, sample[path][mode], n, accepted))
          .length;

      lines.push(
        `| ${group} | ${percent(count('on', 1, ['correct']), target.length)} | ${percent(count('off', 1, ['correct']), target.length)} | ${percent(count('on', k, ['correct']), target.length)} | ${percent(count('off', k, ['correct']), target.length)} | ${percent(count('on', k, ['correct', 'similar']), target.length)} | ${percent(count('off', k, ['correct', 'similar']), target.length)} |`,
      );
    }

    const onlyOn = results.samples.filter(
      (sample) =>
        hit(sample, sample[path].on, k, ['correct']) &&
        !hit(sample, sample[path].off, k, ['correct']),
    );
    const onlyOff = results.samples.filter(
      (sample) =>
        !hit(sample, sample[path].on, k, ['correct']) &&
        hit(sample, sample[path].off, k, ['correct']),
    );

    lines.push('');
    lines.push(
      `- 맞음@${k} 기준 ON에서만 맞은 입력: ${onlyOn.map((sample) => sample.name).join(', ') || '없음'}`,
    );
    lines.push(
      `- 맞음@${k} 기준 OFF에서만 맞은 입력: ${onlyOff.map((sample) => sample.name).join(', ') || '없음'}`,
    );
    lines.push('');
    lines.push('| 입력 | ON 상위 후보 | OFF 상위 후보 |');
    lines.push('|---|---|---|');

    const describe = (sample: SampleResult, list: RankedCandidate[]) =>
      list
        .map((item) => {
          const menu = results.menus[String(item.menuId)];
          const label = labelOf(sample.id, item.menuId);
          const brand = menu.brand ? ` [${menu.brand}]` : '';

          return `${label ? MARK[label] : '·'} ${menu.name}${brand}`.replace(
            /\|/g,
            '\\|',
          );
        })
        .join('<br>') || '(후보 없음)';

    for (const sample of results.samples) {
      const input = sample.brand ? `${sample.name} (${sample.brand})` : sample.name;

      lines.push(
        `| ${input} | ${describe(sample, sample[path].on)} | ${describe(sample, sample[path].off)} |`,
      );
    }

    lines.push('');
  }

  const summaryPath = resolve(outDir, 'summary.md');

  writeFileSync(summaryPath, `${lines.join('\n')}\n`);
  console.log('[VECTOR_EVAL] summary written', { summaryPath });
};

const main = async (): Promise<void> => {
  const { command, flags, getString } = parseArgs(process.argv.slice(2));

  if (command !== 'run' && command !== 'aggregate') {
    throw new Error('명령은 run 또는 aggregate');
  }

  const outDir = resolve(getString('out'));

  if (command === 'run') {
    await run(
      outDir,
      resolve(getString('samples', resolve(__dirname, 'samples.json'))),
      flags.get('allow-embedding-calls') === true,
    );
    return;
  }

  aggregate(outDir, resolve(getString('labels')));
};

main().catch((error) => {
  console.error('[VECTOR_EVAL] aborted', error);
  process.exit(1);
});
