import { existsSync, readFileSync } from 'fs';
import { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';

const isEnabled = (value: string | undefined): boolean =>
  ['1', 'true', 'yes', 'y'].includes((value ?? '').toLowerCase());

const createSslOptions = (): PostgresConnectionOptions['ssl'] => {
  if (!isEnabled(process.env.VECTOR_DB_SSL)) {
    return undefined;
  }

  const caPath = process.env.VECTOR_DB_SSL_CA_PATH;

  if (caPath && existsSync(caPath)) {
    return {
      ca: readFileSync(caPath).toString(),
      rejectUnauthorized: true,
    };
  }

  return {
    rejectUnauthorized: isEnabled(process.env.VECTOR_DB_SSL_REJECT_UNAUTHORIZED),
  };
};

const DEFAULT_VECTOR_DB_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_VECTOR_DB_QUERY_TIMEOUT_MS = 5000;
// 서버 쪽 statement_timeout이 먼저 쿼리를 취소하도록 클라이언트 쪽 query_timeout은 이만큼 늦게 둔다.
const CLIENT_QUERY_TIMEOUT_MARGIN_MS = 1000;

// 비었거나 숫자가 아니면 기본값, 0이면 타임아웃 없음(pg 의미 그대로).
const readTimeoutMs = (value: string | undefined, fallback: number): number => {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
};

// 벡터 DB가 멈춰도 요청이 끝없이 기다리지 않고 오류로 끝나게 한다. 오류가 나면 호출부가
// 벡터를 끈 경로로 넘어간다(#39 "## 결정": 연결·쿼리 기본 5초, 임베딩 API 20초는 그대로).
// - connectTimeoutMS: TypeORM이 pg Pool의 connectionTimeoutMillis로 넘긴다(새 연결과 풀에서 연결을 기다리는 시간).
// - statement_timeout: PostgreSQL 서버가 이 시간을 넘긴 쿼리를 취소한다.
// - query_timeout: 네트워크가 멈춰 서버 응답이 없을 때를 위한 클라이언트 쪽 안전장치.
export const createVectorDbTimeoutOptions = (): Pick<
  PostgresConnectionOptions,
  'connectTimeoutMS' | 'extra'
> => {
  const connectTimeoutMs = readTimeoutMs(
    process.env.VECTOR_DB_CONNECT_TIMEOUT_MS,
    DEFAULT_VECTOR_DB_CONNECT_TIMEOUT_MS,
  );
  const queryTimeoutMs = readTimeoutMs(
    process.env.VECTOR_DB_QUERY_TIMEOUT_MS,
    DEFAULT_VECTOR_DB_QUERY_TIMEOUT_MS,
  );

  return {
    connectTimeoutMS: connectTimeoutMs,
    extra: {
      statement_timeout: queryTimeoutMs,
      query_timeout:
        queryTimeoutMs > 0
          ? queryTimeoutMs + CLIENT_QUERY_TIMEOUT_MARGIN_MS
          : 0,
    },
  };
};

export const createVectorDataSourceOptions = (): PostgresConnectionOptions => ({
  type: 'postgres',
  host: process.env.VECTOR_DB_HOST ?? 'localhost',
  port: Number(process.env.VECTOR_DB_PORT ?? 5432),
  username: process.env.VECTOR_DB_USERNAME ?? 'vector_user',
  password: process.env.VECTOR_DB_PASSWORD ?? 'vector_password',
  database: process.env.VECTOR_DB_NAME ?? 'melo_vector',
  synchronize: false,
  logging: false,
  ssl: createSslOptions(),
  ...createVectorDbTimeoutOptions(),
});
