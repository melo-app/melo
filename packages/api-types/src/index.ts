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
// 백엔드 Swagger 데코레이터(src/decorators/*-api-response-decorator.ts)에 required가 없어
// 생성 타입은 message?·statusCode?·data?처럼 선택 속성이지만, 실제 응답에는 세 키가 항상 있다.
type SuccessBody<P extends ApiPath, M extends ApiMethod<P>> = JsonBody<
  Responses<P, M>[Extract<keyof Responses<P, M>, SuccessStatus>]
>;

/**
 * 성공 응답 data. 생성 타입의 선택 속성(`data?`)에서 undefined를 뺀다.
 * - 문서에 성공 응답 스키마가 없는 엔드포인트(리다이렉트, /health 등)는 never.
 * - `NullApiResponse` 데코레이터(data가 항상 null)는 문서에 타입 없이 `{nullable: true}`로 적혀
 *   생성 타입이 unknown이 된다. 이 경우만 null로 바꾼다.
 * - 한계: 데코레이터가 nullable을 적지 않은 DTO는 핸들러가 null을 돌려줘도(`data ?? null`) 타입에 null이 없다.
 *   데코레이터 보강은 #8.
 */
export type ApiData<P extends ApiPath, M extends ApiMethod<P>> = [
  SuccessBody<P, M>,
] extends [never]
  ? never // never extends {...}는 참이라 먼저 걸러야 unknown이 되지 않는다
  : SuccessBody<P, M> extends { data?: infer D }
    ? unknown extends D
      ? null
      : Exclude<D, undefined>
    : never;

/** 성공 응답 전체 `{ message, statusCode, data }`(세 키 모두 필수). */
export type ApiSuccess<P extends ApiPath, M extends ApiMethod<P>> = [
  SuccessBody<P, M>,
] extends [never]
  ? never
  : {
      message: string;
      statusCode: number;
      data: ApiData<P, M>;
    };

/**
 * 요청 본문. 문서에 적힌 content 타입(application/json 또는 multipart/form-data)별 본문의 union.
 * 본문이 없으면 never.
 * multipart 파일 필드(`format: binary`)는 openapi-typescript 기본값대로 string으로 나온다.
 * 업로드 본문(FormData)에는 이 타입을 그대로 쓰지 않는다(파일 타입 변환은 #8에서 정한다).
 */
export type ApiRequestBody<P extends ApiPath, M extends ApiMethod<P>> =
  NonNullable<ApiOperation<P, M>['requestBody']> extends {
    content: infer C;
  }
    ? C[keyof C]
    : never;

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
