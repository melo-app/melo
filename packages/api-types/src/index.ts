// 생성 타입(schema.gen.ts)을 웹·앱이 쓰기 쉽게 꺼내는 보조 타입. 이 파일은 손으로 관리한다.
// schema.gen.ts는 `make generate`로만 다시 만든다(직접 고치지 않는다).
//
// 사용 예:
//   import type { ApiData, ApiSuccess, Schema } from '@melo/api-types';
//   type Profile = ApiData<'/profile/getProfile', 'get'>;        // ProfileResponseDto
//   type ProfileRes = ApiSuccess<'/profile/getProfile', 'get'>;  // { message; statusCode; data: ProfileResponseDto }
//   type Menu = Schema<'MenuResponseDto'>;
import type { components, operations, paths } from './schema.gen';

export type { components, operations, paths };

/** 백엔드 DTO 스키마 전체. `Schemas['ProfileResponseDto']`처럼 쓴다. */
export type Schemas = components['schemas'];
/** DTO 하나. `Schema<'ProfileResponseDto'>` */
export type Schema<Name extends keyof Schemas> = Schemas[Name];

type HttpMethod =
  | 'get'
  | 'put'
  | 'post'
  | 'delete'
  | 'options'
  | 'head'
  | 'patch'
  | 'trace';

/** 문서에 있는 API 경로. 경로 변수는 `{id}`처럼 문서 표기 그대로다. */
export type ApiPath = keyof paths;

/** 그 경로에 실제로 있는 HTTP 메서드(생성 타입에서 `never`인 메서드는 뺀다). */
export type ApiMethod<P extends ApiPath> = {
  [M in HttpMethod]: [NonNullable<paths[P][M]>] extends [never] ? never : M;
}[HttpMethod];

/** 경로 + 메서드의 operation(파라미터·요청 본문·응답). */
export type ApiOperation<
  P extends ApiPath,
  M extends ApiMethod<P>,
> = NonNullable<paths[P][M]>;

type Responses<P extends ApiPath, M extends ApiMethod<P>> = ApiOperation<
  P,
  M
>['responses'];

type JsonBody<R> = R extends { content: { 'application/json': infer B } }
  ? B
  : never;

type SuccessStatus = 200 | 201 | 202 | 204;

// 성공 응답 래퍼: ResponseTransformInterceptor가 만든다. data는 핸들러 반환값이고 없으면 null이다.
// 백엔드 데코레이터(src/decorators/*-api-response-decorator.ts)가 세 키를 required로 적어
// 생성 타입도 `ResponseDto & { message: string; statusCode: number; data: X }`처럼 세 키가 필수다.
type SuccessBody<P extends ApiPath, M extends ApiMethod<P>> = JsonBody<
  Responses<P, M>[Extract<keyof Responses<P, M>, SuccessStatus>]
>;

/**
 * 성공 응답 data.
 * - 문서에 JSON 성공 응답이 없는 엔드포인트(로그인 리다이렉트 302, `GET /`의 text/html,
 *   항상 403인 `POST /adminAuth/signin`)는 never. 래퍼 없는 `/health`도 data가 없어 never다.
 * - data가 항상 null인 엔드포인트(`NullApiResponse`)는 문서에 `nullable + enum: [null]`로 적혀 null이다.
 */
export type ApiData<P extends ApiPath, M extends ApiMethod<P>> = [
  SuccessBody<P, M>,
] extends [never]
  ? never // never extends {...}는 참이라 먼저 걸러야 unknown이 되지 않는다
  : SuccessBody<P, M> extends { data: infer D }
    ? D
    : never;

/**
 * 래퍼 없이 JSON을 돌려주는 엔드포인트의 응답 body(지금은 `GET /health`의 `{ ok: boolean }`뿐).
 * 래퍼가 있는 엔드포인트에는 `ApiSuccess`를 쓴다.
 */
export type ApiResponseBody<
  P extends ApiPath,
  M extends ApiMethod<P>,
> = SuccessBody<P, M>;

/** 성공 응답 전체 `{ message, statusCode, data }`(세 키 모두 필수). */
export type ApiSuccess<P extends ApiPath, M extends ApiMethod<P>> = [
  ApiData<P, M>,
] extends [never]
  ? never // 래퍼가 없는 엔드포인트(/health 등)도 never
  : {
      message: string;
      statusCode: number;
      data: ApiData<P, M>;
    };

/**
 * 요청 본문. 문서에 적힌 content 타입(application/json 또는 multipart/form-data)별 본문의 union.
 * 본문이 없으면 never.
 * multipart 파일 필드(`format: binary`)는 `Blob`이다(scripts/generate.mjs의 transform).
 * 웹의 `File`은 그대로 넣을 수 있고, RN은 `{ uri, name, type }`을 Blob으로 캐스팅해 넣는다.
 */
export type ApiRequestBody<P extends ApiPath, M extends ApiMethod<P>> =
  NonNullable<ApiOperation<P, M>['requestBody']> extends {
    content: infer C;
  }
    ? C[keyof C]
    : never;

type MultipartBody<P extends ApiPath, M extends ApiMethod<P>> =
  NonNullable<ApiOperation<P, M>['requestBody']> extends {
    content: { 'multipart/form-data': infer B };
  }
    ? B
    : never;

type FileKeys<B> = {
  [K in keyof B]-?: NonNullable<B[K]> extends Blob ? K : never;
}[keyof B];

/** multipart 업로드의 파일 필드 이름(FormData 키). 예: `'image'`. multipart가 아니면 never. */
export type ApiUploadFileField<
  P extends ApiPath,
  M extends ApiMethod<P>,
> = FileKeys<MultipartBody<P, M>>;

/**
 * multipart 업로드에서 파일을 뺀 나머지 필드. 없으면 `{}`. multipart가 아니면 never.
 * 백엔드 요청 DTO 타입 그대로라 숫자 필드는 number다(FormData는 문자열로 보낸다.
 * 서버가 숫자로 바꾸지 않는 필드가 있다: README "알려진 문제").
 */
export type ApiUploadFields<P extends ApiPath, M extends ApiMethod<P>> = [
  MultipartBody<P, M>,
] extends [never]
  ? never
  : Omit<MultipartBody<P, M>, FileKeys<MultipartBody<P, M>>>;

/** query 파라미터. 없으면 never. */
export type ApiQuery<P extends ApiPath, M extends ApiMethod<P>> = NonNullable<
  ApiOperation<P, M>['parameters']['query']
>;

/** path 파라미터(`{id}` 등). 없으면 never. */
export type ApiPathParams<
  P extends ApiPath,
  M extends ApiMethod<P>,
> = NonNullable<ApiOperation<P, M>['parameters']['path']>;

/**
 * 에러 응답. 전역 CustomHttpExceptionFilter가 만든다.
 * - message: 보통 문자열이고, ValidationPipe 검증 실패(400)는 문자열 배열이다.
 * - error: 예외 클래스 이름(예: 'BadRequestException', 'UnauthorizedException').
 */
export type ApiError = {
  message: string | string[];
  statusCode: number;
  error: string;
};
