// 백엔드 생성 타입(@melo/api-types)을 웹 API 클라이언트 호출 모양에 맞춘 타입.
// 호출부는 타입 인자를 쓰지 않는다. endpoint 문자열과 method로 요청 body·query와 응답 data 타입이 정해진다.
//   appApiData({ endpoint: "/home/search", method: "POST", body }) → ApiData<"/home/search", "post">
import type {
  ApiData,
  ApiMethod,
  ApiPath,
  ApiQuery,
  ApiRequestBody,
  ApiUploadFileField,
} from "@melo/api-types";

import type { HttpMethod } from "@/shared/api/bridge/nativeBridge.types";

export type { ApiPath };

/** 경로 P에 있는 메서드의 웹 표기(대문자). 예: "POST" */
export type ApiHttpMethod<P extends ApiPath> = Extract<HttpMethod, Uppercase<ApiMethod<P>>>;

/** 웹 표기 메서드("POST")를 생성 타입 표기("post")로 바꾼다. */
export type ToApiMethod<P extends ApiPath, M extends ApiHttpMethod<P>> = Extract<
  ApiMethod<P>,
  Lowercase<M>
>;

// 문서에 본문·query가 있으면 필수, 없으면 넣을 수 없다
type BodyOption<B> = [B] extends [never] ? { body?: never } : { body: B };
type ParamsOption<Q> = [Q] extends [never] ? { params?: never } : { params: Q };

/** appApi·webApi·platformApi(…Data) 요청. 런타임에 보내는 내용은 RequestOptions와 같다. */
export type ApiEndpointRequest<P extends ApiPath, M extends ApiHttpMethod<P>> = {
  endpoint: P;
  method: M;
  timeoutMs?: number;
} & BodyOption<ApiRequestBody<P, ToApiMethod<P, M>>> &
  ParamsOption<ApiQuery<P, ToApiMethod<P, M>>>;

/** 그 요청의 성공 응답 data. */
export type ApiEndpointData<P extends ApiPath, M extends ApiHttpMethod<P>> = ApiData<
  P,
  ToApiMethod<P, M>
>;

// 제네릭 P에서도 "post"가 그 경로의 메서드임을 TS가 알 수 있게 Extract로 감싼다
type PostOf<P extends ApiPath> = Extract<ApiMethod<P>, "post">;

/** POST multipart 업로드가 있는 경로(앱 IMAGE_UPLOAD_REQUEST로 보내는 곳). */
export type ApiUploadPath = {
  [P in ApiPath]: [ApiUploadFileField<P, PostOf<P>>] extends [never] ? never : P;
}[ApiPath];

/** 업로드 경로의 파일 필드 이름(FormData 키). 예: "image" */
export type ApiUploadField<P extends ApiUploadPath> = ApiUploadFileField<P, PostOf<P>>;

/** 업로드 경로의 성공 응답 data. */
export type ApiUploadData<P extends ApiUploadPath> = ApiData<P, PostOf<P>>;
