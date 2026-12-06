import {
  createVectorDataSourceOptions,
  createVectorDbTimeoutOptions,
} from './vector-db-options';

describe('vector DB timeout options (#39)', () => {
  const originalEnv = {
    connect: process.env.VECTOR_DB_CONNECT_TIMEOUT_MS,
    query: process.env.VECTOR_DB_QUERY_TIMEOUT_MS,
  };

  const setEnv = (connect?: string, query?: string) => {
    if (connect === undefined) {
      delete process.env.VECTOR_DB_CONNECT_TIMEOUT_MS;
    } else {
      process.env.VECTOR_DB_CONNECT_TIMEOUT_MS = connect;
    }

    if (query === undefined) {
      delete process.env.VECTOR_DB_QUERY_TIMEOUT_MS;
    } else {
      process.env.VECTOR_DB_QUERY_TIMEOUT_MS = query;
    }
  };

  afterEach(() => setEnv(originalEnv.connect, originalEnv.query));

  it('환경변수가 없으면 연결·쿼리 모두 5초를 쓴다', () => {
    setEnv();

    expect(createVectorDbTimeoutOptions()).toEqual({
      connectTimeoutMS: 5000,
      extra: { statement_timeout: 5000 },
    });
  });

  it('환경변수 값을 쓴다', () => {
    setEnv('3000', '2500');

    expect(createVectorDbTimeoutOptions()).toEqual({
      connectTimeoutMS: 3000,
      extra: { statement_timeout: 2500 },
    });
  });

  it('0이면 타임아웃을 끈다', () => {
    setEnv('0', '0');

    expect(createVectorDbTimeoutOptions()).toEqual({
      connectTimeoutMS: 0,
      extra: { statement_timeout: 0 },
    });
  });

  it('빈 값·숫자가 아닌 값·음수는 기본값으로 둔다', () => {
    setEnv('', 'abc');
    expect(createVectorDbTimeoutOptions()).toEqual({
      connectTimeoutMS: 5000,
      extra: { statement_timeout: 5000 },
    });

    setEnv('-1', '-1');
    expect(createVectorDbTimeoutOptions()).toEqual({
      connectTimeoutMS: 5000,
      extra: { statement_timeout: 5000 },
    });
  });

  // 클라이언트 쪽 query_timeout은 걸린 뒤 연결이 고장 난 채 풀로 돌아가므로 넣지 않는다.
  it('DataSource 옵션에 타임아웃이 들어가고 클라이언트 쪽 query_timeout은 없다', () => {
    setEnv();

    const options = createVectorDataSourceOptions();

    expect(options).toEqual(
      expect.objectContaining({
        type: 'postgres',
        connectTimeoutMS: 5000,
        extra: { statement_timeout: 5000 },
      }),
    );
    expect(options.extra).not.toHaveProperty('query_timeout');
  });
});
