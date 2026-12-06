import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  BlockedError,
  HttpFetcher,
  HttpResponse,
} from '../crawl-common/polite-requester';
import {
  categorySearchUrl,
  expandSearchRect,
  splitRect,
  KakaoCrawlOptions,
  KakaoCrawlStore,
  KakaoPlaceCrawler,
  panelUrl,
  parseRects,
  Rect,
} from './kakao-place-crawler';
import { parseCategorySearch, parsePanelMenus } from './kakao-place-parser';

const fixture = (name: string) =>
  readFileSync(join(__dirname, '__fixtures__', name), 'utf8');

const RECT: Rect = [127, 37, 127.2, 37.2];

const POLICY = {
  minDelayMs: 1000,
  maxDelayMs: 3000,
  maxRetries: 2,
  backoffBaseMs: 10000,
  maxConsecutiveBlocks: 2,
};

const OPTIONS: KakaoCrawlOptions = {
  restApiKey: 'test-key',
  categoryGroup: 'FD6',
  rects: [RECT],
  district: '송파구',
  maxDepth: 3,
  excludedCategories: ['술집'],
  search: { ...POLICY, minDelayMs: 0, maxDelayMs: 0 },
  panel: POLICY,
  appVersion: '6.6.0',
  concurrency: 1,
  maxPlaces: 0,
  discoverOnly: false,
};

class FakeFetcher implements HttpFetcher {
  readonly calls: string[] = [];
  readonly headers: Array<Record<string, string> | undefined> = [];

  constructor(
    private readonly routes: Record<string, Array<HttpResponse | Error>>,
  ) {}

  async get(
    url: string,
    headers?: Record<string, string>,
  ): Promise<HttpResponse> {
    this.calls.push(url);
    this.headers.push(headers);
    const queue = this.routes[url];
    if (!queue?.length) return { status: 404, body: '' };
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) throw next;
    return next;
  }
}

const ok = (name: string): HttpResponse => ({
  status: 200,
  body: fixture(name),
});

// 검색 결과를 테스트 안에서 직접 만든다.
const searchPage = (
  totalCount: number,
  ids: string[],
  isEnd = true,
): HttpResponse => ({
  status: 200,
  body: JSON.stringify({
    meta: {
      total_count: totalCount,
      pageable_count: totalCount,
      is_end: isEnd,
    },
    documents: ids.map((id) => ({
      id,
      place_name: `식당${id}`,
      category_name: '음식점 > 한식',
      road_address_name: `서울 송파구 가상로 ${id}`,
      address_name: '',
    })),
  }),
});

const quarters = ([x1, y1, x2, y2]: Rect): Rect[] => {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  return [
    [x1, y1, mx, my],
    [mx, y1, x2, my],
    [x1, my, mx, y2],
    [mx, my, x2, y2],
  ];
};

describe('KakaoPlaceCrawler', () => {
  let dir: string;
  let store: KakaoCrawlStore;
  let sleeps: number[];

  const crawler = (
    fetcher: HttpFetcher,
    options: Partial<KakaoCrawlOptions> = {},
  ) =>
    new KakaoPlaceCrawler({ ...OPTIONS, ...options }, store, {
      fetcher,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
      log: () => undefined,
    });

  const lines = (path: string) =>
    readFileSync(path, 'utf8').split('\r\n').filter(Boolean);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kakao-crawl-'));
    store = new KakaoCrawlStore(dir);
    sleeps = [];
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('송파구 식당만 식당 CSV에, 메뉴는 메뉴 1개당 1행으로 메뉴 CSV에 쓴다', async () => {
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1)]: [ok('category-search.json')],
      [panelUrl('1000001')]: [ok('panel-menus.json')],
      [panelUrl('1000002')]: [ok('panel-no-menu.json')],
    });

    const summary = await crawler(fetcher).run();

    expect(summary).toEqual({
      searchedRects: 1,
      truncatedRects: 0,
      failedRects: 0,
      discoveredPlaces: 3,
      restaurants: 2,
      excludedByCategory: 1,
      crawledPlaces: 2,
      skippedPlaces: 0,
      failedPlaces: 0,
      menuRows: 2,
      menuRowsWithPhoto: 1,
    });
    // 강남구(1000004)는 버리고, 술집(1000003)은 메뉴를 요청하지 않는다.
    expect(fetcher.calls).not.toContain(panelUrl('1000003'));
    expect(fetcher.calls).not.toContain(panelUrl('1000004'));
    expect(lines(store.restaurantsPath)).toEqual([
      '﻿장소id,식당명,주소',
      '1000001,가상 고기집,서울 송파구 가상로 1',
      '1000002,"가상 ""초밥"", 송파점",서울 송파구 송파동 2-2',
    ]);
    expect(lines(store.menusPath)).toEqual([
      '﻿메뉴명,사진URL,식당id',
      '생 갈매기,http://t1.kakaocdn.net/mystore/FAKE0001,1000001',
      '"된장찌개, 공기밥",,1000001',
    ]);
    expect(sleeps.every((ms) => ms === 0 || ms === 2000)).toBe(true);
  });

  it('로컬 API에는 REST API 키를, panel3에는 pf·appVersion·Referer 헤더를 보낸다', async () => {
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1)]: [searchPage(1, ['1'])],
      [panelUrl('1')]: [ok('panel-no-menu.json')],
    });
    await crawler(fetcher).run();
    expect(fetcher.headers).toEqual([
      { Authorization: 'KakaoAK test-key' },
      {
        pf: 'web',
        appVersion: '6.6.0',
        Referer: 'https://place.map.kakao.com/',
      },
    ]);
  });

  it('사각형 여러 개를 차례로 검색하고, 겹쳐 나온 장소와 주소 필터 밖 장소는 한 번만·넣지 않는다', async () => {
    const second: Rect = [127.2, 37, 127.4, 37.2];
    const capitalPage = (ids: string[], address: string): HttpResponse => ({
      status: 200,
      body: JSON.stringify({
        meta: { total_count: ids.length, is_end: true },
        documents: ids.map((id) => ({
          id,
          place_name: `식당${id}`,
          category_name: '음식점 > 한식',
          road_address_name: address,
        })),
      }),
    });
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1)]: [
        capitalPage(['1', '2'], '경기 수원시 장안구 가상로 1'),
      ],
      [categorySearchUrl(second, 1)]: [
        {
          status: 200,
          body: JSON.stringify({
            meta: { total_count: 2, is_end: true },
            documents: [
              {
                id: '2',
                place_name: '식당2',
                category_name: '음식점 > 한식',
                road_address_name: '경기 수원시 팔달구 가상로 2',
              },
              {
                id: '3',
                place_name: '식당3',
                category_name: '음식점 > 한식',
                road_address_name: '경기 용인시 수지구 가상로 3',
              },
            ],
          }),
        },
      ],
    });

    const summary = await crawler(fetcher, {
      rects: [RECT, second],
      district: '경기 수원시',
      discoverOnly: true,
    }).run();

    expect(summary.searchedRects).toBe(2);
    expect(summary.discoveredPlaces).toBe(2);
    expect(lines(store.restaurantsPath).slice(1)).toEqual([
      '1,식당1,경기 수원시 장안구 가상로 1',
      '2,식당2,경기 수원시 장안구 가상로 1',
    ]);
    // 다시 실행하면 두 사각형 모두 끝난 것으로 보고 요청하지 않는다.
    const again = new FakeFetcher({});
    await crawler(again, {
      rects: [RECT, second],
      district: '경기 수원시',
      discoverOnly: true,
    }).run();
    expect(again.calls).toEqual([]);
  });

  it('45곳을 넘는 사각형은 4등분해 검색하고, 다시 실행하면 끝난 사각형을 요청하지 않는다', async () => {
    const children = quarters(RECT);
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1)]: [searchPage(60, [])],
      [categorySearchUrl(children[0], 1)]: [searchPage(1, ['1'])],
      [categorySearchUrl(children[1], 1)]: [searchPage(1, ['2'])],
      [categorySearchUrl(children[2], 1)]: [searchPage(0, [])],
      [categorySearchUrl(children[3], 1)]: [searchPage(1, ['1'])],
    });

    const summary = await crawler(fetcher, { discoverOnly: true }).run();

    expect(summary).toMatchObject({ searchedRects: 4, discoveredPlaces: 2 });
    expect(fetcher.calls).toHaveLength(5);

    const second = new FakeFetcher({});
    await crawler(second, { discoverOnly: true }).run();
    expect(second.calls).toEqual([]);
    expect(lines(store.restaurantsPath)).toHaveLength(1 + 2);
  });

  it('결과가 여러 쪽이면 is_end까지 쪽을 넘긴다', async () => {
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1)]: [searchPage(20, ['1', '2'], false)],
      [categorySearchUrl(RECT, 2)]: [searchPage(20, ['3'], true)],
    });
    const summary = await crawler(fetcher, { discoverOnly: true }).run();
    expect(summary.discoveredPlaces).toBe(3);
    expect(fetcher.calls).toHaveLength(2);
  });

  it('최대 깊이에서도 45곳을 넘으면 넓히지 않은 사각형으로 받을 수 있는 만큼만 받고 개수를 센다', async () => {
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1)]: [searchPage(55, ['9'], false)],
      [categorySearchUrl(RECT, 1, 'FD6', false)]: [
        searchPage(50, ['1'], false),
      ],
      [categorySearchUrl(RECT, 2, 'FD6', false)]: [
        searchPage(50, ['2'], false),
      ],
      [categorySearchUrl(RECT, 3, 'FD6', false)]: [
        searchPage(50, ['3'], false),
      ],
    });
    const summary = await crawler(fetcher, {
      maxDepth: 0,
      discoverOnly: true,
    }).run();
    expect(summary).toMatchObject({ truncatedRects: 1, discoveredPlaces: 3 });
    // 넓힌 첫 쪽 + 넓히지 않은 1~3쪽. 4쪽은 카카오가 주지 않으므로 요청하지 않는다
    expect(fetcher.calls).toHaveLength(4);
    // 다시 실행해도 일부만 받은 사각형 수가 남는다
    const again = await crawler(new FakeFetcher({}), {
      maxDepth: 0,
      discoverOnly: true,
    }).run();
    expect(again.truncatedRects).toBe(1);
  });

  it('나누면 폭이 MIN_SPLIT_DEG보다 작아지는 사각형은 최대 깊이 전이라도 나누지 않는다', async () => {
    // 1.5e-5도 정사각형: 4등분하면 7.5e-6도라 좌표 6자리 반올림에 걸린다.
    const tiny: Rect = [127.1, 37.1, 127.100015, 37.100015];
    const fetcher = new FakeFetcher({
      [categorySearchUrl(tiny, 1)]: [searchPage(50, [], false)],
      [categorySearchUrl(tiny, 1, 'FD6', false)]: [
        searchPage(50, ['1'], false),
      ],
      [categorySearchUrl(tiny, 2, 'FD6', false)]: [
        searchPage(50, ['2'], false),
      ],
      [categorySearchUrl(tiny, 3, 'FD6', false)]: [
        searchPage(50, ['3'], false),
      ],
    });
    const summary = await crawler(fetcher, {
      rects: [tiny],
      maxDepth: 12,
      discoverOnly: true,
    }).run();
    expect(summary).toMatchObject({ truncatedRects: 1, discoveredPlaces: 3 });
    expect(fetcher.calls).toHaveLength(4);
  });

  it('가로세로 비가 2를 넘는 사각형은 긴 축으로만 2등분하고 깊이로 세지 않는다', async () => {
    const strip: Rect = [127, 37, 127.08, 37.01];
    const halves: Rect[] = [
      [127, 37, 127.04, 37.01],
      [127.04, 37, 127.08, 37.01],
    ];
    const fetcher = new FakeFetcher({
      [categorySearchUrl(strip, 1)]: [searchPage(60, [])],
      [categorySearchUrl(halves[0], 1)]: [searchPage(1, ['1'])],
      [categorySearchUrl(halves[1], 1)]: [searchPage(1, ['2'])],
    });
    // 최대 깊이 0이어도 긴 축 2등분은 한다.
    const summary = await crawler(fetcher, {
      rects: [strip],
      maxDepth: 0,
      discoverOnly: true,
    }).run();
    expect(summary).toMatchObject({ searchedRects: 2, truncatedRects: 0 });
    expect(readFileSync(store.rectsPath, 'utf8').split('\n')[0]).toBe(
      'split 127.000000,37.000000,127.080000,37.010000',
    );
  });

  it('로컬 API가 401(키 오류)이면 재시도 없이 멈추고 사각형을 완료로 남기지 않는다', async () => {
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1)]: [
        { status: 401, body: '{"errorType":"AccessDeniedError"}' },
      ],
    });
    await expect(crawler(fetcher).run()).rejects.toThrow('HTTP 401');
    expect(fetcher.calls).toHaveLength(1);
    expect(store.completedRects().size).toBe(0);
  });

  it('로컬 API 429는 백오프 후 재시도한다', async () => {
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1)]: [
        { status: 429, body: '' },
        searchPage(1, ['1']),
      ],
    });
    const summary = await crawler(fetcher, { discoverOnly: true }).run();
    expect(summary.discoveredPlaces).toBe(1);
    expect(sleeps).toContain(12500);
  });

  it('panel3가 연속 차단(403·JSON 아닌 200)되면 멈추고, 다음 실행에서 남은 식당부터 이어간다', async () => {
    const search = {
      [categorySearchUrl(RECT, 1)]: [searchPage(2, ['1', '2'])],
    };
    const first = new FakeFetcher({
      ...search,
      [panelUrl('1')]: [{ status: 403, body: 'Restricted User Agent' }],
      [panelUrl('2')]: [{ status: 200, body: '<html>차단</html>' }],
    });

    await expect(crawler(first).run()).rejects.toBeInstanceOf(BlockedError);
    expect(first.calls.filter((url) => url === panelUrl('1'))).toHaveLength(
      1 + POLICY.maxRetries,
    );
    expect(readFileSync(store.failedPath, 'utf8')).toContain('request-failed');

    const second = new FakeFetcher({
      [panelUrl('1')]: [ok('panel-menus.json')],
      [panelUrl('2')]: [ok('panel-no-menu.json')],
    });
    const summary = await crawler(second).run();
    expect(second.calls).toEqual([panelUrl('1'), panelUrl('2')]);
    expect(summary).toMatchObject({ crawledPlaces: 2, failedPlaces: 0 });
  });

  it('메뉴가 없는 식당과 없는 장소(404)는 완료로 남겨 다시 요청하지 않는다', async () => {
    await crawler(
      new FakeFetcher({
        [categorySearchUrl(RECT, 1)]: [searchPage(2, ['1', '2'])],
        [panelUrl('1')]: [ok('panel-no-menu.json')],
      }),
    ).run();
    expect(readFileSync(store.failedPath, 'utf8')).toContain('http-404');

    const second = new FakeFetcher({});
    const summary = await crawler(second).run();
    expect(second.calls).toEqual([]);
    expect(summary.skippedPlaces).toBe(2);
  });

  it('메뉴 행을 쓰고 완료 기록 전에 끊긴 식당도 다시 수집하지 않고, 잘린 마지막 줄은 지운다', async () => {
    writeFileSync(
      store.placesPath,
      `${JSON.stringify({ id: '1', name: 'a', address: '서울 송파구 a', category: '' })}\n` +
        `${JSON.stringify({ id: '2', name: 'b', address: '서울 송파구 b', category: '' })}\n{"id":"3`,
    );
    writeFileSync(
      store.rectsPath,
      `leaf ${RECT.map((v) => v.toFixed(6)).join(',')}\n`,
    );
    writeFileSync(
      store.menusPath,
      '﻿메뉴명,사진URL,식당id\r\n김밥,,1\r\n라면,,2',
    );
    const fetcher = new FakeFetcher({
      [panelUrl('2')]: [ok('panel-no-menu.json')],
    });

    const summary = await crawler(fetcher).run();

    expect(fetcher.calls).toEqual([panelUrl('2')]);
    expect(summary).toMatchObject({ discoveredPlaces: 2, crawledPlaces: 1 });
    expect(lines(store.menusPath)).toEqual([
      '﻿메뉴명,사진URL,식당id',
      '김밥,,1',
    ]);
  });

  it('panel3 400·401(헤더 거절 등)은 완료로 남기지 않고 차단처럼 재시도하다 멈춘다', async () => {
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1)]: [searchPage(2, ['1', '2'])],
      [panelUrl('1')]: [{ status: 401, body: '' }],
      [panelUrl('2')]: [{ status: 400, body: '' }],
    });
    await expect(crawler(fetcher).run()).rejects.toBeInstanceOf(BlockedError);
    expect(store.menuDonePlaceIds().size).toBe(0);
  });

  it('형식이 맞지 않는 200 검색 응답은 재시도한다', async () => {
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1)]: [
        { status: 200, body: '<html>점검 중</html>' },
        searchPage(1, ['1']),
      ],
    });
    const summary = await crawler(fetcher, { discoverOnly: true }).run();
    expect(summary).toMatchObject({ discoveredPlaces: 1, failedRects: 0 });
  });

  it('재시도를 소진한 검색 사각형은 실패로 세고 다음 실행에서 다시 검색한다', async () => {
    const children = quarters(RECT);
    const routes = {
      [categorySearchUrl(RECT, 1)]: [searchPage(60, [])],
      [categorySearchUrl(children[0], 1)]: [searchPage(1, ['1'])],
      [categorySearchUrl(children[2], 1)]: [searchPage(0, [])],
      [categorySearchUrl(children[3], 1)]: [searchPage(0, [])],
    };
    const first = new FakeFetcher({
      ...routes,
      [categorySearchUrl(children[1], 1)]: [new Error('socket hang up')],
    });
    const summary = await crawler(first, {
      discoverOnly: true,
      search: { ...OPTIONS.search, maxConsecutiveBlocks: 5 },
    }).run();
    expect(summary.failedRects).toBe(1);

    const second = new FakeFetcher({
      [categorySearchUrl(children[1], 1)]: [searchPage(1, ['2'])],
    });
    const again = await crawler(second, { discoverOnly: true }).run();
    expect(second.calls).toEqual([categorySearchUrl(children[1], 1)]);
    expect(again).toMatchObject({ failedRects: 0, discoveredPlaces: 2 });
  });

  it('CE7(카페)은 카페 그룹으로 검색하고 카페를 제외하지 않으며 메뉴를 요청하지 않는다', async () => {
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1, 'CE7')]: [ok('cafe-category-search.json')],
    });

    const summary = await crawler(fetcher, {
      categoryGroup: 'CE7',
      excludedCategories: [],
      discoverOnly: true,
    }).run();

    expect(fetcher.calls).toEqual([categorySearchUrl(RECT, 1, 'CE7')]);
    expect(fetcher.calls[0]).toContain('category_group_code=CE7');
    // 강남구(2000003)만 주소 필터로 빠지고 카페·디저트카페는 남는다.
    expect(summary).toMatchObject({
      discoveredPlaces: 2,
      restaurants: 2,
      excludedByCategory: 0,
      crawledPlaces: 0,
    });
    expect(store.discoveredPlaces().get('2000002')?.category).toBe(
      '음식점 > 카페 > 디저트카페',
    );
    expect(readFileSync(store.categoryGroupPath, 'utf8')).toBe('CE7\n');
  });

  it('CE7(카페)에 메뉴 수집이나 카테고리 제외 필터를 주면 거부한다', () => {
    const fetcher = new FakeFetcher({});
    expect(() =>
      crawler(fetcher, { categoryGroup: 'CE7', excludedCategories: [] }),
    ).toThrow('--discover-only');
    expect(() =>
      crawler(fetcher, { categoryGroup: 'CE7', discoverOnly: true }),
    ).toThrow('제외 필터');
  });

  it('음식점(FD6) 출력 폴더에서는 CE7을 수집하지 않는다(기록 없는 3hyeonS/menu-ranker#32 이전 폴더 포함)', async () => {
    writeFileSync(
      store.rectsPath,
      `leaf ${RECT.map((v) => v.toFixed(6)).join(',')}\n`,
    );
    const fetcher = new FakeFetcher({});
    await expect(
      crawler(fetcher, {
        categoryGroup: 'CE7',
        excludedCategories: [],
        discoverOnly: true,
      }).run(),
    ).rejects.toThrow('FD6 수집용');
    expect(fetcher.calls).toEqual([]);

    // FD6로는 그대로 이어서 실행되고 그룹을 기록한다.
    await crawler(fetcher, { discoverOnly: true }).run();
    expect(readFileSync(store.categoryGroupPath, 'utf8')).toBe('FD6\n');
  });

  it('결과 파일만 남은 이전 음식점 폴더나 그룹 기록이 비어 있는 폴더도 FD6으로 보고 CE7을 거부한다', async () => {
    const cafe = {
      categoryGroup: 'CE7' as const,
      excludedCategories: [],
      discoverOnly: true,
    };
    writeFileSync(store.menusPath, '﻿메뉴명,사진URL,식당id\r\n');
    await expect(crawler(new FakeFetcher({}), cafe).run()).rejects.toThrow(
      'FD6 수집용',
    );
    writeFileSync(store.categoryGroupPath, '');
    await expect(crawler(new FakeFetcher({}), cafe).run()).rejects.toThrow(
      'FD6 수집용',
    );
  });

  it('그룹 기록만 있고 다른 파일이 없으면(첫 요청에서 멈춘 폴더) 새 그룹으로 다시 기록한다', async () => {
    writeFileSync(store.categoryGroupPath, 'FD6\n');
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1, 'CE7')]: [searchPage(0, [])],
    });
    await crawler(fetcher, {
      categoryGroup: 'CE7',
      excludedCategories: [],
      discoverOnly: true,
    }).run();
    expect(readFileSync(store.categoryGroupPath, 'utf8')).toBe('CE7\n');
  });

  it('카페(CE7) 출력 폴더에서는 FD6을 수집하지 않는다', async () => {
    writeFileSync(store.categoryGroupPath, 'CE7\n');
    writeFileSync(
      store.rectsPath,
      `leaf ${RECT.map((v) => v.toFixed(6)).join(',')}\n`,
    );
    await expect(
      crawler(new FakeFetcher({}), { discoverOnly: true }).run(),
    ).rejects.toThrow('CE7 수집용');
  });

  it('--max-places만큼만 메뉴를 수집한다', async () => {
    const fetcher = new FakeFetcher({
      [categorySearchUrl(RECT, 1)]: [searchPage(2, ['1', '2'])],
      [panelUrl('1')]: [ok('panel-no-menu.json')],
    });
    const summary = await crawler(fetcher, { maxPlaces: 1 }).run();
    expect(summary.crawledPlaces).toBe(1);
    expect(fetcher.calls).not.toContain(panelUrl('2'));
  });
});

describe('kakao-place-parser', () => {
  it('카테고리 검색: 도로명 주소가 없으면 지번 주소를 쓴다', () => {
    const page = parseCategorySearch(fixture('category-search.json'));
    expect(page.totalCount).toBe(4);
    expect(page.isEnd).toBe(true);
    expect(page.places[1]).toEqual({
      id: '1000002',
      name: '가상 "초밥", 송파점',
      address: '서울 송파구 송파동 2-2',
      category: '음식점 > 일식',
    });
  });

  it('카테고리 검색 형식이 아니면 오류', () => {
    expect(() => parseCategorySearch('{"errorType":"x"}')).toThrow();
  });

  it('panel3: 메뉴 이름 없는 항목은 빼고 블로그 사진(menus.photos)은 쓰지 않는다', () => {
    const menus = parsePanelMenus(JSON.parse(fixture('panel-menus.json')));
    expect(menus).toEqual([
      {
        name: '생 갈매기',
        photoUrl: 'http://t1.kakaocdn.net/mystore/FAKE0001',
      },
      { name: '된장찌개, 공기밥', photoUrl: '' },
    ]);
    expect(parsePanelMenus(JSON.parse(fixture('panel-no-menu.json')))).toEqual(
      [],
    );
  });
});

describe('expandSearchRect', () => {
  it('요청 사각형을 긴 변의 1%만큼 넓히고 URL에도 넓힌 값을 보낸다', () => {
    const expanded = expandSearchRect([126.58, 37.455, 126.615, 37.46]);
    expected(expanded, [126.57965, 37.45465, 126.61535, 37.46035]);
    expect(categorySearchUrl([126.58, 37.455, 126.615, 37.46], 2)).toContain(
      `rect=${encodeURIComponent('126.579650,37.454650,126.615350,37.460350')}`,
    );
  });

  it('아주 작은 사각형도 최소 1e-5도는 넓힌다', () => {
    expected(
      expandSearchRect([127, 37, 127.0001, 37.0001]),
      [126.99999, 36.99999, 127.00011, 37.00011],
    );
  });

  function expected(actual: Rect, values: number[]) {
    actual.forEach((value, index) =>
      expect(value).toBeCloseTo(values[index], 9),
    );
  }
});

describe('splitRect', () => {
  it('비가 2 이하면 4등분(서울 지역 사각형과 같은 진행 기록), 넘으면 긴 축으로 2등분한다', () => {
    expect(splitRect([127.05, 37.455, 127.2, 37.555])).toHaveLength(4);
    expect(splitRect([0, 0, 2, 1])).toHaveLength(4);
    expect(splitRect([0, 0, 3, 1])).toEqual([
      [0, 0, 1.5, 1],
      [1.5, 0, 3, 1],
    ]);
    expect(splitRect([0, 0, 1, 3])).toEqual([
      [0, 0, 1, 1.5],
      [0, 1.5, 1, 3],
    ]);
  });
});

describe('parseRects', () => {
  it('사각형 하나 또는 ;로 이은 여러 개를 읽는다', () => {
    expect(parseRects('127.05,37.455,127.2,37.555')).toEqual([
      [127.05, 37.455, 127.2, 37.555],
    ]);
    expect(
      parseRects('126.5,37.4,126.51,37.41;126.6,37.4,126.62,37.42;'),
    ).toEqual([
      [126.5, 37.4, 126.51, 37.41],
      [126.6, 37.4, 126.62, 37.42],
    ]);
  });

  it('형식이 틀리거나 비었으면 거부한다', () => {
    expect(() => parseRects('127,37,127.1')).toThrow('x1,y1,x2,y2');
    expect(() => parseRects('127.1,37,127,37.1')).toThrow('x1,y1,x2,y2');
    expect(() => parseRects('127,37,127.1,37.1;abc')).toThrow('abc');
    expect(() => parseRects(';')).toThrow('사각형이 없습니다');
  });
});
