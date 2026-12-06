// 식당 메뉴 분류·AI 태그(3hyeonS/menu-ranker#52)의 Gemini 호출부. 묶음 호출 → 틀린 항목만 한 번 다시 묻기 → 결과 레코드.
// GeminiClient 뒤에 있으므로 테스트는 FakeGeminiClient로 응답·오류·타임아웃을 주입한다.
//
// 즉시 중지(3hyeonS/menu-ranker#41에서 402 크레딧 소진·429 월 지출 한도를 재시도하며 실패를 쌓은 일을 막는다):
//   HTTP 429·402와, 다시 보내도 소용없는 401·403·400(API 키 오류·결제 미설정)을 받으면 새 묶음을 시작하지 않고 멈춘다.
//   멈춘 묶음의 메뉴는 결과를 쓰지 않으므로 같은 명령을 다시 실행하면 이어서 처리한다.
import type {
  GeminiClient,
  GeminiJsonResult,
} from '../../src/gemini/gemini-client';
import { MenuClass } from '../../src/restaurant/entity/restaurant-menu-classification.entity';
import {
  buildClassificationPrompt,
  buildClassificationRecord,
  ClassificationRecord,
  ClassificationTarget,
  FinalClassification,
  finalizeClassification,
  parseClassificationResponse,
  toPromptItem,
} from './menu-classification';

/** 이 HTTP 상태를 받으면 전체 실행을 멈춘다. */
export const STOP_HTTP_STATUSES: ReadonlySet<number> = new Set([
  401, 402, 403, 429,
]);

/**
 * 실행 전체를 멈출 오류면 그 HTTP 상태를 돌려준다.
 * 400은 프롬프트 문제일 수도 있어 기본은 재시도 대상이다. 다만 Gemini가 잘못된 API 키(INVALID_ARGUMENT + API_KEY_INVALID)와
 * 결제 미설정(FAILED_PRECONDITION)도 400으로 돌려주므로, 이 둘은 멈춘다.
 */
export function stopStatusOf(error: unknown): number | null {
  const status = httpStatusOf(error);
  if (status == null) return null;
  if (STOP_HTTP_STATUSES.has(status)) return status;
  if (status !== 400) return null;
  const body = (
    error as {
      response?: {
        data?: {
          error?: { status?: unknown; message?: unknown; details?: unknown };
        };
      };
    }
  ).response?.data?.error;
  if (body?.status === 'FAILED_PRECONDITION') return status;
  const reasons = Array.isArray(body?.details)
    ? body.details.map((detail) => (detail as { reason?: unknown })?.reason)
    : [];
  if (reasons.includes('API_KEY_INVALID')) return status;
  return typeof body?.message === 'string' && /api key/i.test(body.message)
    ? status
    : null;
}

export interface ClassifierOptions {
  client: GeminiClient;
  /** 이 모델 하나만 호출한다(fallback 모델 없음). */
  model: string;
  batchSize: number;
  concurrency: number;
  /** 요청 시작 사이 최소 간격(분당 요청 수 제한). 0이면 제한 없음. */
  minRequestIntervalMs: number;
  /** 호출 실패(5xx·타임아웃·JSON 아님 등) 때 같은 묶음을 다시 보내는 횟수. 중지 상태 코드는 다시 보내지 않는다. */
  maxRetries: number;
  retryBaseDelayMs: number;
  timeoutMs: number;
  onRecord: (
    record: ClassificationRecord,
    target: ClassificationTarget,
  ) => void | Promise<void>;
  onBatchDone?: (stats: ClassifierStats) => void;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => Date;
}

export interface ClassifierStop {
  status: number;
  message: string;
}

export interface ClassifierStats {
  targetCount: number;
  doneCount: number;
  okCount: number;
  failedCount: number;
  requestCount: number;
  /** 같은 요청을 다시 보낸 횟수(호출 실패) */
  retryCount: number;
  /** 틀린 항목만 모아 다시 물은 요청 수 */
  formatRetryCount: number;
  inputTokens: number;
  outputTokens: number;
  byClass: Partial<Record<MenuClass, number>>;
  /** 중지 상태 코드를 받아 멈췄으면 그 내용. 남은 메뉴는 결과를 쓰지 않았다. */
  stopped: ClassifierStop | null;
}

type CallOutcome =
  | {
      kind: 'ok';
      values: Map<string, FinalClassification>;
      model: string;
    }
  | { kind: 'failed'; error: string }
  | { kind: 'stopped' };

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function errorMessage(error: unknown): string {
  const data = (
    error as { response?: { data?: { error?: { message?: unknown } } } }
  )?.response?.data?.error?.message;
  if (typeof data === 'string' && data) return data;
  return error instanceof Error ? error.message : String(error);
}

export function httpStatusOf(error: unknown): number | null {
  const status = (error as { response?: { status?: unknown } })?.response
    ?.status;
  return typeof status === 'number' ? status : null;
}

function chunk<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

export class MenuClassifier {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly now: () => Date;
  private nextRequestAt = 0;
  private readonly stats: ClassifierStats = {
    targetCount: 0,
    doneCount: 0,
    okCount: 0,
    failedCount: 0,
    requestCount: 0,
    retryCount: 0,
    formatRetryCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    byClass: {},
    stopped: null,
  };

  constructor(private readonly options: ClassifierOptions) {
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? (() => new Date());
  }

  async run(
    targets: readonly ClassificationTarget[],
  ): Promise<ClassifierStats> {
    this.stats.targetCount += targets.length;
    const queue = chunk(targets, this.options.batchSize);
    const workers = Array.from(
      { length: Math.max(1, Math.min(this.options.concurrency, queue.length)) },
      async () => {
        for (
          let batch = queue.shift();
          batch && !this.stats.stopped;
          batch = queue.shift()
        ) {
          await this.processBatch(batch);
          this.options.onBatchDone?.(this.snapshot());
        }
      },
    );
    await Promise.all(workers);
    return this.snapshot();
  }

  private snapshot(): ClassifierStats {
    return {
      ...this.stats,
      byClass: { ...this.stats.byClass },
      stopped: this.stats.stopped ? { ...this.stats.stopped } : null,
    };
  }

  private async processBatch(
    batch: readonly ClassificationTarget[],
  ): Promise<void> {
    const tokens = new Map(
      batch.map((target) => [target.key, { input: 0, output: 0 }]),
    );
    const first = await this.call(batch, tokens);
    if (first.kind === 'stopped') return;

    const values = first.kind === 'ok' ? first.values : new Map();
    let model = first.kind === 'ok' ? first.model : null;
    let error = first.kind === 'failed' ? first.error : null;
    // 틀린 항목(분류 없음·태그 빠짐)만 한 번 다시 묻는다. 호출 자체가 실패했으면 다시 묻지 않는다.
    const incomplete = batch.filter(
      (target) => !values.get(target.key)?.complete,
    );
    // 재질문이 중지로 끝나면 그 항목은 쓰지 않는다(다음 실행에서 다시 처리).
    let skipKeys = new Set<string>();
    if (first.kind === 'ok' && incomplete.length > 0) {
      this.stats.formatRetryCount += 1;
      const second = await this.call(incomplete, tokens);
      if (second.kind === 'stopped') {
        skipKeys = new Set(incomplete.map((target) => target.key));
      } else if (second.kind === 'ok') {
        model = model ?? second.model;
        for (const [key, value] of second.values) {
          // 재질문에서 분류만이라도 나아졌으면 바꾼다.
          if (value.complete || !values.get(key)?.menuClass) {
            values.set(key, value);
          }
        }
      } else {
        error = second.error;
      }
    }

    for (const target of batch) {
      if (skipKeys.has(target.key)) continue;
      const final =
        values.get(target.key) ?? finalizeClassification(null, target.side);
      const tokenUse = tokens.get(target.key);
      const record = buildClassificationRecord(target, final, {
        model: model ?? this.options.model,
        inputTokens: tokenUse.input,
        outputTokens: tokenUse.output,
        error,
        now: this.now(),
      });
      this.stats.doneCount += 1;
      if (record.status === 'ok') {
        this.stats.okCount += 1;
        this.stats.byClass[record.menuClass] =
          (this.stats.byClass[record.menuClass] ?? 0) + 1;
      } else {
        this.stats.failedCount += 1;
      }
      await this.options.onRecord(record, target);
    }
  }

  private stop(status: number, error: unknown): void {
    if (!this.stats.stopped) {
      this.stats.stopped = { status, message: errorMessage(error) };
    }
  }

  private async call(
    targets: readonly ClassificationTarget[],
    tokens: Map<string, { input: number; output: number }>,
  ): Promise<CallOutcome> {
    const items = targets.map((target, index) =>
      toPromptItem(target, String(index + 1)),
    );
    const prompt = buildClassificationPrompt(items);
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= this.options.maxRetries; attempt += 1) {
      if (this.stats.stopped) return { kind: 'stopped' };
      if (attempt > 0) {
        this.stats.retryCount += 1;
        // 지수 백오프 + 지터(0.5~1.5배).
        await this.sleep(
          this.options.retryBaseDelayMs *
            2 ** (attempt - 1) *
            (0.5 + this.random()),
        );
      }
      await this.waitForRequestSlot();
      if (this.stats.stopped) return { kind: 'stopped' };
      this.stats.requestCount += 1;
      // HttpGeminiClient는 모델 시도 실패를 ServiceUnavailableException으로 바꿔 던지므로,
      // 원래 HTTP 상태는 onAttemptError에서 받는다. Fake·다른 구현은 던진 오류의 상태를 본다.
      let attemptError: unknown = null;
      let result: GeminiJsonResult<unknown>;
      try {
        result = await this.options.client.generateJsonWithUsage<unknown>({
          modelGroup: 'text',
          models: [this.options.model],
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0,
            responseMimeType: 'application/json',
          },
          timeoutMs: this.options.timeoutMs,
          unavailableMessage: 'Gemini menu classification unavailable',
          onAttemptError: (error) => {
            attemptError = error;
          },
        });
      } catch (error) {
        const status = stopStatusOf(attemptError) ?? stopStatusOf(error);
        if (status != null) {
          this.stop(status, attemptError ?? error);
          return { kind: 'stopped' };
        }
        lastError = attemptError ?? error;
        continue;
      }

      const input = result.usage?.promptTokenCount ?? 0;
      const output = result.usage?.candidatesTokenCount ?? 0;
      this.stats.inputTokens += input;
      this.stats.outputTokens += output;
      for (const target of targets) {
        const use = tokens.get(target.key);
        use.input += Math.round(input / targets.length);
        use.output += Math.round(output / targets.length);
      }
      const parsed = parseClassificationResponse(
        result.value,
        items.map((item) => item.id),
      );
      const values = new Map<string, FinalClassification>();
      items.forEach((item, index) => {
        const target = targets[index];
        const value = parsed.get(item.id);
        if (value) {
          values.set(target.key, finalizeClassification(value, target.side));
        }
      });
      return { kind: 'ok', values, model: result.model };
    }

    return {
      kind: 'failed',
      error: `Gemini call failed after ${this.options.maxRetries + 1} attempts: ${errorMessage(lastError)}`,
    };
  }

  // 동시 요청이 여럿이어도 시작 시각이 minRequestIntervalMs 이상 벌어지게 순서대로 자리를 잡는다.
  private async waitForRequestSlot(): Promise<void> {
    const interval = this.options.minRequestIntervalMs;
    if (interval <= 0) return;
    const now = Date.now();
    const startAt = Math.max(now, this.nextRequestAt);
    this.nextRequestAt = startAt + interval;
    if (startAt > now) {
      await this.sleep(startAt - now);
    }
  }
}
