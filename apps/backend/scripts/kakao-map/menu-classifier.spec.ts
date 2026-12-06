import { FakeGeminiClient } from '../../src/gemini/fake-gemini.client';
import {
  ClassificationRecord,
  ClassificationTarget,
  collectBrandClassificationTargets,
  collectKakaoClassificationTargets,
} from './menu-classification';
import { ClassifierOptions, MenuClassifier } from './menu-classifier';

const categories = new Map<string, string | null>([['p1', '음식점 > 한식']]);

function kakaoTargets(names: string[]): ClassificationTarget[] {
  // 매장 수가 같으면 키 순서로 정렬되므로 이름 순서를 지키도록 매장 수를 다르게 준다.
  const rows = names.flatMap((name, index) =>
    Array.from({ length: names.length - index }, (_, store) => ({
      placeId: store === 0 ? 'p1' : `p1-${index}-${store}`,
      name,
    })),
  );
  const byPlace = new Map(categories);
  rows.forEach((row) => byPlace.set(row.placeId, '음식점 > 한식'));
  return collectKakaoClassificationTargets(rows, byPlace).targets;
}

function item(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    class: '식사',
    type: '덮밥',
    basis: 'explicit',
    protein: 4,
    balance: 4,
    lightness: 4,
    ...overrides,
  };
}

const usage = (prompt: number, candidates: number) => ({
  promptTokenCount: prompt,
  candidatesTokenCount: candidates,
  totalTokenCount: prompt + candidates,
});

const httpError = (status: number, message = 'error') =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data: { error: { message } } },
  });

function createClassifier(
  client: FakeGeminiClient,
  overrides: Partial<ClassifierOptions> = {},
) {
  const records: ClassificationRecord[] = [];
  const sleep = jest.fn().mockResolvedValue(undefined);
  const classifier = new MenuClassifier({
    client,
    model: 'gemini-2.5-flash-lite',
    batchSize: 20,
    concurrency: 1,
    minRequestIntervalMs: 0,
    maxRetries: 2,
    retryBaseDelayMs: 1000,
    timeoutMs: 60_000,
    onRecord: (record) => {
      records.push(record);
    },
    sleep,
    random: () => 0.5,
    now: () => new Date('2026-11-29T00:00:00Z'),
    ...overrides,
  });
  return { classifier, records, sleep };
}

const promptOf = (client: FakeGeminiClient, index: number) =>
  (client.requests[index].contents[0].parts[0] as { text: string }).text;

describe('MenuClassifier', () => {
  it('classifies a batch with one pinned model and splits tokens per menu', async () => {
    const client = new FakeGeminiClient('gemini-2.5-flash-lite').respondJson(
      [item('1'), item('2', { class: '사이드', protein: 1, balance: 1 })],
      usage(1000, 100),
    );
    const { classifier, records } = createClassifier(client);

    const stats = await classifier.run(kakaoTargets(['제육덮밥', '공기밥']));

    expect(client.requests).toHaveLength(1);
    expect(client.requests[0]).toMatchObject({
      modelGroup: 'text',
      models: ['gemini-2.5-flash-lite'],
      timeoutMs: 60_000,
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
      },
    });
    expect(promptOf(client, 0)).toContain('"name":"제육덮밥"');
    expect(records).toEqual([
      expect.objectContaining({
        sampleName: '제육덮밥',
        status: 'ok',
        menuClass: 'meal',
        proteinScore: 4,
        lowConfidence: false,
        model: 'gemini-2.5-flash-lite',
        inputTokens: 500,
        outputTokens: 50,
        error: null,
        classifiedAt: '2026-11-29T00:00:00.000Z',
      }),
      expect.objectContaining({ sampleName: '공기밥', menuClass: 'side' }),
    ]);
    expect(stats).toMatchObject({
      targetCount: 2,
      okCount: 2,
      failedCount: 0,
      requestCount: 1,
      inputTokens: 1000,
      outputTokens: 100,
      byClass: { meal: 1, side: 1 },
      stopped: null,
    });
  });

  it('asks again only for missing or invalid items', async () => {
    const client = new FakeGeminiClient()
      .respondJson([item('1'), item('2', { lightness: 9 })], usage(1000, 100))
      .respondJson([item('1', { lightness: 2 })], usage(400, 40));
    const { classifier, records } = createClassifier(client);

    const stats = await classifier.run(
      kakaoTargets(['제육덮밥', '치즈돈까스', '오늘의메뉴']),
    );

    expect(client.requests).toHaveLength(2);
    const retried = JSON.parse(
      promptOf(client, 1).slice(promptOf(client, 1).lastIndexOf('입력:\n') + 4),
    );
    expect(retried.map((entry: { name: string }) => entry.name)).toEqual([
      '치즈돈까스',
      '오늘의메뉴',
    ]);
    expect(
      records.map((record) => [
        record.sampleName,
        record.status,
        record.lightnessScore,
      ]),
    ).toEqual([
      ['제육덮밥', 'ok', 4],
      ['치즈돈까스', 'ok', 2],
      ['오늘의메뉴', 'failed', null],
    ]);
    expect(records[2].error).toBe('missing or invalid response item');
    expect(stats).toMatchObject({
      formatRetryCount: 1,
      okCount: 2,
      failedCount: 1,
    });
  });

  it('retries timeouts and 5xx with backoff, then records failures as no tags', async () => {
    const client = new FakeGeminiClient()
      .failWith(
        Object.assign(new Error('timeout of 60000ms exceeded'), {
          code: 'ECONNABORTED',
        }),
      )
      .failWith(httpError(503, 'overloaded'))
      .failUnavailable();
    const { classifier, records, sleep } = createClassifier(client);

    const stats = await classifier.run(kakaoTargets(['제육덮밥']));

    expect(client.requests).toHaveLength(3);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000]);
    expect(records).toEqual([
      expect.objectContaining({
        status: 'failed',
        menuClass: null,
        proteinScore: null,
        error: expect.stringContaining('after 3 attempts'),
      }),
    ]);
    expect(stats).toMatchObject({
      retryCount: 2,
      failedCount: 1,
      stopped: null,
    });
  });

  it.each([429, 402])(
    'stops at once on HTTP %d and leaves unfinished menus unwritten',
    async (status) => {
      const client = new FakeGeminiClient()
        .respondJson([item('1')], usage(100, 10))
        .failWith(httpError(status, 'Your prepayment credits are depleted'))
        .respondJson([item('1')], usage(100, 10));
      const { classifier, records, sleep } = createClassifier(client, {
        batchSize: 1,
      });

      const stats = await classifier.run(
        kakaoTargets(['제육덮밥', '김치찌개', '된장찌개']),
      );

      // 중지 상태는 재시도하지 않고, 남은 묶음도 보내지 않는다.
      expect(client.requests).toHaveLength(2);
      expect(client.pendingResponseCount).toBe(1);
      expect(sleep).not.toHaveBeenCalled();
      expect(records.map((record) => record.sampleName)).toEqual(['제육덮밥']);
      expect(stats.stopped).toEqual({
        status,
        message: 'Your prepayment credits are depleted',
      });
      expect(stats).toMatchObject({ doneCount: 1, targetCount: 3 });
    },
  );

  it.each([
    [
      'invalid API key',
      {
        status: 'INVALID_ARGUMENT',
        message: 'API key not valid. Please pass a valid API key.',
        details: [{ reason: 'API_KEY_INVALID' }],
      },
    ],
    [
      'billing not enabled',
      {
        status: 'FAILED_PRECONDITION',
        message: 'User location is not supported',
      },
    ],
  ])('stops on HTTP 400 for %s', async (_, body) => {
    const client = new FakeGeminiClient().failWith(
      Object.assign(new Error('Request failed with status code 400'), {
        response: { status: 400, data: { error: body } },
      }),
    );
    const { classifier, records } = createClassifier(client);

    const stats = await classifier.run(kakaoTargets(['제육덮밥']));

    expect(client.requests).toHaveLength(1);
    expect(stats.stopped?.status).toBe(400);
    expect(records).toEqual([]);
  });

  it('retries other HTTP 400 errors as ordinary failures', async () => {
    const client = new FakeGeminiClient()
      .failWith(httpError(400, 'Request contains an invalid argument.'))
      .respondJson([item('1')]);
    const { classifier, records } = createClassifier(client);

    const stats = await classifier.run(kakaoTargets(['제육덮밥']));

    expect(stats.stopped).toBeNull();
    expect(records[0]).toMatchObject({ status: 'ok' });
  });

  it('reads the HTTP status passed to onAttemptError (HttpGeminiClient wraps it)', async () => {
    const client = new FakeGeminiClient();
    jest
      .spyOn(client, 'generateJsonWithUsage')
      .mockImplementation(async (request) => {
        request.onAttemptError?.(httpError(429, 'monthly spending cap'), {
          index: 0,
          model: 'gemini-2.5-flash-lite',
        });
        throw new Error('Gemini menu classification unavailable');
      });
    const { classifier, records } = createClassifier(client);

    const stats = await classifier.run(kakaoTargets(['제육덮밥']));

    expect(stats.stopped).toEqual({
      status: 429,
      message: 'monthly spending cap',
    });
    expect(records).toEqual([]);
  });

  it('keeps first-pass results when the format retry is stopped', async () => {
    const client = new FakeGeminiClient()
      .respondJson([item('1')], usage(100, 10))
      .failWith(httpError(429));
    const { classifier, records } = createClassifier(client);

    const stats = await classifier.run(kakaoTargets(['제육덮밥', '김치찌개']));

    expect(records.map((record) => [record.sampleName, record.status])).toEqual(
      [['제육덮밥', 'ok']],
    );
    expect(stats.stopped?.status).toBe(429);
  });

  it('applies the cafe drink rule and non-food rule after the AI answer', async () => {
    const [drink] = collectBrandClassificationTargets([
      {
        brand: '스타벅스',
        brandCategory: '카페',
        menuName: '프로틴 쉐이크',
        menuCategory: '음료',
      },
    ]);
    const [coupon] = kakaoTargets(['리뷰이벤트 쿠폰']);
    const client = new FakeGeminiClient().respondJson([
      item('1', { class: '음료', protein: 5, balance: 3, lightness: 3 }),
      item('2', {
        class: '비음식',
        protein: null,
        balance: null,
        lightness: null,
      }),
    ]);
    const { classifier, records } = createClassifier(client);

    await classifier.run([drink, coupon]);

    expect(promptOf(client, 0)).toContain('"cafe":true');
    expect(records).toEqual([
      expect.objectContaining({
        scope: 'brand',
        menuClass: 'drink',
        proteinScore: 1,
        balanceScore: 1,
        lightnessScore: 3,
        tagRule: 'cafe_drink',
      }),
      expect.objectContaining({
        menuClass: 'non_food',
        status: 'ok',
        proteinScore: null,
        lowConfidence: null,
      }),
    ]);
  });

  it('does not send a non-array response as a format retry when nothing parsed', async () => {
    const client = new FakeGeminiClient()
      .respondJson({ message: 'not an array' })
      .respondJson([item('1')]);
    const { classifier, records } = createClassifier(client);

    await classifier.run(kakaoTargets(['제육덮밥']));

    // 응답은 왔으므로 틀린 항목 재질문 한 번으로 처리한다.
    expect(client.requests).toHaveLength(2);
    expect(records[0]).toMatchObject({ status: 'ok' });
  });
});
