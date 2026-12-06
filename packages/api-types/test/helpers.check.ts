// 보조 타입(src/index.ts)이 생성 타입에서 기대한 모양을 꺼내는지 컴파일 시점에 확인한다.
// 실행하지 않는다. `make api-types-typecheck`(tsc --noEmit)가 이 파일까지 검사한다.
// 여기 쓴 엔드포인트의 응답이 바뀌면 이 파일도 실패한다. 그때는 계약 변경인지 먼저 확인한다.
import type {
  ApiData,
  ApiError,
  ApiMethod,
  ApiQuery,
  ApiRequestBody,
  ApiResponseBody,
  ApiSuccess,
  ApiUploadFields,
  ApiUploadFileField,
  paths,
  Schema,
} from '../src';

type RawProfileSuccess =
  paths['/profile/getProfile']['get']['responses'][200]['content']['application/json'];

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
  // 생성 타입 자체도 래퍼 세 키가 필수다(데코레이터 required, #24)
  Expect<Equal<RawProfileSuccess['message'], string>>,
  Expect<Equal<RawProfileSuccess['statusCode'], number>>,
  Expect<Equal<undefined extends RawProfileSuccess['data'] ? true : false, false>>,
  // 래퍼 없는 JSON 응답(/health)은 ApiResponseBody로 꺼내고 ApiData·ApiSuccess는 never
  Expect<Equal<ApiResponseBody<'/health', 'get'>, { ok: boolean }>>,
  Expect<Equal<ApiData<'/health', 'get'>, never>>,
  Expect<Equal<ApiSuccess<'/health', 'get'>, never>>,
  // JSON 성공 응답이 없는 엔드포인트: text/html, 302 리다이렉트, 항상 403
  Expect<Equal<ApiData<'/', 'get'>, never>>,
  Expect<Equal<ApiData<'/userAuth/kakao', 'get'>, never>>,
  Expect<Equal<ApiData<'/adminAuth/signin', 'post'>, never>>,
  // nullable 컬럼은 null을 포함한다
  Expect<Equal<Schema<'MenuResponseDto'>['brand'], string | null>>,
  Expect<Equal<Schema<'MenuSimpleResponseDto'>['sugars'], number | null>>,
  Expect<Equal<Schema<'WeightStepsResponseDto'>['weight'], number | null>>,
  // 토큰 재발급은 user가 아니라 member
  Expect<
    Equal<
      keyof ApiData<'/commonAuth/refresh', 'post'>,
      'accessToken' | 'refreshToken' | 'member'
    >
  >,
  // 식사 사진 업로드는 URL 문자열 하나
  Expect<Equal<ApiData<'/home/uploadMealImage', 'post'>, string>>,
  // multipart: 파일 필드는 Blob, 파일 필드 이름과 나머지 필드를 따로 꺼낸다
  Expect<Equal<ApiUploadFileField<'/home/recognizeFoodImage', 'post'>, 'image'>>,
  Expect<Equal<ApiUploadFields<'/home/recognizeFoodImage', 'post'>, {}>>,
  Expect<
    Equal<
      ApiUploadFields<'/home/uploadMealImage', 'post'>,
      { date: string; time: number }
    >
  >,
  Expect<Equal<ApiUploadFileField<'/profile/getProfile', 'get'>, never>>,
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

// multipart 파일 필드에는 Blob(웹의 File 포함)을 넣는다
export const uploadBodyCheck: ApiRequestBody<
  '/home/recognizeFoodImage',
  'post'
> = { image: new Blob(['x'], { type: 'image/jpeg' }) };
