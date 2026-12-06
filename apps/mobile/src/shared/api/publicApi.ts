import type {
  ApiMethod,
  ApiPath,
  ApiQuery,
  ApiRequestBody,
  ApiSuccess,
} from "@melo/api-types";
import axios, { type AxiosRequestConfig } from "axios";

// 생성 타입(@melo/api-types)과 앱 API 호출을 잇는 타입. 호출부는 타입 인자를 쓰지 않고
// endpoint 문자열에서 요청 body·query·응답 타입이 정해진다(이슈 #28 "## 결정", 웹 #27과 같은 방식).

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL;

/** POST가 있는 API 경로 */
export type ApiPostPath = {
  [P in ApiPath]: "post" extends ApiMethod<P> ? P : never;
}[ApiPath];

// 제네릭 P에서는 TS가 "post"가 ApiMethod<P>에 든다고 추론하지 못해 Extract로 좁힌다(값은 "post")
type Post<P extends ApiPostPath> = Extract<ApiMethod<P>, "post">;
type PostBody<P extends ApiPostPath> = ApiRequestBody<P, Post<P>>;
type PostQuery<P extends ApiPostPath> = ApiQuery<P, Post<P>>;

type HasBody<P extends ApiPostPath> = [PostBody<P>] extends [never] ? false : true;
// query가 없으면 none, 모든 키가 선택이면 optional, 필수 키가 있으면 required
type QueryMode<P extends ApiPostPath> = [PostQuery<P>] extends [never]
  ? "none"
  : Partial<PostQuery<P>> extends PostQuery<P>
    ? "optional"
    : "required";

/** POST 성공 응답 `{ message, statusCode, data }` */
export type ApiPostResponse<P extends ApiPostPath> = ApiSuccess<P, Post<P>>;

/** axios 설정. `params`(query)는 생성 타입으로 검사한다 */
export type ApiPostConfig<P extends ApiPostPath> = Omit<AxiosRequestConfig, "params"> &
  (QueryMode<P> extends "none"
    ? { params?: undefined }
    : QueryMode<P> extends "optional"
      ? { params?: PostQuery<P> }
      : { params: PostQuery<P> });

/**
 * endpoint 뒤 인자 `(body, config)`. 문서에 body가 있으면 body가 필수, 없으면 null·생략만 받는다.
 * 필수 query가 있으면 `config.params`도 필수다.
 */
export type ApiPostArgs<P extends ApiPostPath> =
  HasBody<P> extends true
    ? QueryMode<P> extends "required"
      ? [body: PostBody<P>, config: ApiPostConfig<P>]
      : [body: PostBody<P>, config?: ApiPostConfig<P>]
    : QueryMode<P> extends "required"
      ? [body: null | undefined, config: ApiPostConfig<P>]
      : [body?: null, config?: ApiPostConfig<P>];

/** 타입 검사를 마친 인자를 axios에 넘길 모양으로 꺼낸다(런타임에는 그대로 둘 다 넘긴다) */
export function toAxiosPostArgs<P extends ApiPostPath>(args: ApiPostArgs<P>) {
  return args as [body?: unknown, config?: AxiosRequestConfig];
}

/**
 * 토큰 없이 `${API_BASE_URL}${endpoint}`로 바로 POST한다(로그인 콜백·토큰 재발급).
 * apiClient의 토큰·401 재발급 인터셉터를 거치지 않는다.
 */
export function postPublicApi<P extends ApiPostPath>(endpoint: P, ...args: ApiPostArgs<P>) {
  const [body, config] = toAxiosPostArgs<P>(args);
  return axios.post<ApiPostResponse<P>>(`${API_BASE_URL}${endpoint}`, body, config);
}
