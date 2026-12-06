import { isRequestCancellationError } from '../utils/request-abort.util';
import type {
  MenuVectorSearchOptions,
  MenuVectorSearchResult,
  MenuVectorService,
} from './menu-vector.service';

// 벡터 검색(임베딩 API·PostgreSQL) 자체가 실패했다는 표시. 호출부는 이 오류만 잡아 벡터를 끈 경로로
// 넘어가고, 그 밖의 오류(MySQL 등)는 지금처럼 그대로 던진다. message는 원래 오류의 것을 유지해
// 이 오류를 일반 오류로 잡아 message만 남기는 기존 호출부(A1)의 로그가 바뀌지 않게 한다.
export class VectorSearchFailedError extends Error {
  constructor(readonly originalError: unknown) {
    super(
      originalError instanceof Error
        ? originalError.message
        : String(originalError),
    );
    this.name = 'VectorSearchFailedError';
  }
}

// searchMenusByText를 부르고, 실패하면 VectorSearchFailedError로 감싸 던진다.
// 요청 취소 오류는 대체 동작 없이 원래 오류를 그대로 던진다(요청 취소 전파 규칙).
export const searchMenusByTextOrThrowVectorFailure = async (
  menuVectorService: Pick<MenuVectorService, 'searchMenusByText'>,
  query: string,
  options: MenuVectorSearchOptions,
): Promise<MenuVectorSearchResult[]> => {
  try {
    return await menuVectorService.searchMenusByText(query, options);
  } catch (error) {
    if (isRequestCancellationError(error)) {
      throw error;
    }

    throw new VectorSearchFailedError(error);
  }
};
