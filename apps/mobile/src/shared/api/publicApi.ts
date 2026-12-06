import type { ApiMethod, ApiPath, ApiRequestBody, ApiSuccess } from "@melo/api-types";
import axios, { type AxiosRequestConfig } from "axios";

// 생성 타입(@melo/api-types)과 앱 API 호출을 잇는 타입. 호출부는 타입 인자를 쓰지 않고
// endpoint 문자열에서 요청 body·응답 타입이 정해진다(이슈 #28 "## 결정", 웹 #27과 같은 방식).

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL;

/** POST가 있는 API 경로 */
export type ApiPostPath = {
  [P in ApiPath]: "post" extends ApiMethod<P> ? P : never;
}[ApiPath];

// 제네릭 P에서는 TS가 "post"가 ApiMethod<P>에 든다고 추론하지 못해 Extract로 좁힌다(값은 "post")
type Post<P extends ApiPostPath> = Extract<ApiMethod<P>, "post">;

/** POST 성공 응답 `{ message, statusCode, data }` */
export type ApiPostResponse<P extends ApiPostPath> = ApiSuccess<P, Post<P>>;

/** POST 요청 body. 문서에 body가 없으면 null·undefined만 받는다 */
export type ApiPostBody<P extends ApiPostPath> = [ApiRequestBody<P, Post<P>>] extends [never]
  ? null | undefined
  : ApiRequestBody<P, Post<P>>;

/**
 * 토큰 없이 `${API_BASE_URL}${endpoint}`로 바로 POST한다(로그인 콜백·토큰 재발급).
 * apiClient의 토큰·401 재발급 인터셉터를 거치지 않는다.
 */
export function postPublicApi<P extends ApiPostPath>(
  endpoint: P,
  body?: ApiPostBody<P>,
  config?: AxiosRequestConfig,
) {
  return axios.post<ApiPostResponse<P>>(`${API_BASE_URL}${endpoint}`, body, config);
}
