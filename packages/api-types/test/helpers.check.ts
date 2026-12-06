// 보조 타입(src/index.ts)이 생성 타입에서 기대한 모양을 꺼내는지 컴파일 시점에 확인한다.
// 실행하지 않는다. `make api-types-typecheck`(tsc --noEmit)가 이 파일까지 검사한다.
// 여기 쓴 엔드포인트의 응답이 바뀌면 이 파일도 실패한다. 그때는 계약 변경인지 먼저 확인한다.
import type {
  ApiData,
  ApiError,
  ApiMethod,
  ApiQuery,
  ApiRequestBody,
  ApiSuccess,
  Schema,
} from '../src';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
type Expect<T extends true> = T;

export type Checks = [
  // 단일 DTO data
  Expect<
    Equal<ApiData<'/profile/getProfile', 'get'>, Schema<'ProfileResponseDto'>>
  >,
  // 배열 data
  Expect<
    Equal<
      ApiData<'/home/recentMenus', 'post'>,
      Schema<'RecentMenuResponseDto'>[]
    >
  >,
  // 원시값 data
  Expect<Equal<ApiData<'/userAuth/hasUserInfo', 'post'>, boolean>>,
  // data가 항상 null인 엔드포인트(NullApiResponse)
  Expect<Equal<ApiData<'/home/registerMeal', 'post'>, null>>,
  // 래퍼 키는 필수
  Expect<
    Equal<
      ApiSuccess<'/profile/getProfile', 'get'>,
      {
        message: string;
        statusCode: number;
        data: Schema<'ProfileResponseDto'>;
      }
    >
  >,
  // 성공 응답 스키마가 없는 엔드포인트
  Expect<Equal<ApiData<'/health', 'get'>, never>>,
  Expect<Equal<ApiSuccess<'/health', 'get'>, never>>,
  // 경로에 없는 메서드는 고를 수 없다
  Expect<Equal<ApiMethod<'/profile/getProfile'>, 'get'>>,
  // query 파라미터
  Expect<Equal<ApiQuery<'/userAuth/kakao/callback', 'post'>, { code: string }>>,
  // 에러 형식
  Expect<Equal<keyof ApiError, 'message' | 'statusCode' | 'error'>>,
];

// 요청 본문: 실제 요청 DTO 스키마가 나온다
export const requestBodyCheck: ApiRequestBody<'/restaurant/brands', 'post'> = {
  place_ids: ['27531028'],
};
