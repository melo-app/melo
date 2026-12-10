import { QueryFailedError } from 'typeorm';

// PostgreSQL unique_violation의 SQLSTATE. pg 드라이버는 이 값을 error.code에 넣는다.
const POSTGRES_UNIQUE_VIOLATION = '23505';

// UNIQUE 제약 위반인지 확인한다. MySQL ER_DUP_ENTRY(errno 1062), PostgreSQL SQLSTATE 23505(#80).
// PostgreSQL은 오류가 난 트랜잭션을 더 쓸 수 없으므로, 아래 재시도는 트랜잭션 전체를 감싼 operation에만 쓴다.
export function isDuplicateEntryError(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }

  const driverError = error.driverError as
    | { code?: string; errno?: number }
    | undefined;

  return (
    driverError?.code === 'ER_DUP_ENTRY' ||
    driverError?.errno === 1062 ||
    driverError?.code === POSTGRES_UNIQUE_VIOLATION
  );
}

// 조회 후 없으면 insert하는 upsert가 동시 요청에 밀려 UNIQUE 충돌이 나면 한 번 더 실행한다.
// 두 번째 실행에서는 먼저 저장된 행을 조회해 갱신하므로 에러 대신 기존 행을 쓴다.
export async function retryOnceOnDuplicateEntry<T>(
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!isDuplicateEntryError(error)) {
      throw error;
    }

    return await operation();
  }
}
