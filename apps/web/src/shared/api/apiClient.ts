import { API_ERROR_MESSAGE, resolveApiErrorMessage } from "@/shared/api/apiErrorMessage";
import { isNativeApp, requestToApp } from "@/shared/api/bridge/nativeBridge";
import { isRequestAbortError } from "@/shared/api/requestCancellation";
import { captureScreenRequestScope } from "@/shared/api/screenRequests";
import type {
  ApiEndpointData,
  ApiEndpointRequest,
  ApiHttpMethod,
  ApiPath,
} from "@/shared/api/types/apiEndpoint.types";
import {
  type ApiFailResponse,
  type ApiResponse,
  isApiSuccess,
} from "@/shared/api/types/apiResponse.types";

// 런타임에 앱 브리지·fetch로 보내는 요청 모양. 호출부는 생성 타입으로 검사하는 ApiEndpointRequest를 쓴다
export type RequestOptions = {
  endpoint: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  params?: Record<string, string | number | boolean | undefined>;
  timeoutMs?: number;
};

type WebRequestOptions = {
  bearerToken?: string | null;
};

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL.replace(/\/+$/, "");

function appendParams(url: URL, params?: RequestOptions["params"]) {
  if (!params) return;

  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined) return;

    url.searchParams.set(key, String(value));
  });
}

function createFallbackFailResponse(response: Response): ApiFailResponse {
  return {
    message: response.statusText || "요청 처리 중 오류가 발생했습니다",
    statusCode: response.status || 500,
    error: "API_REQUEST_FAILED",
  };
}

function createApiFailResponseFromUnknown(
  error: unknown,
  {
    fallbackError = "API_REQUEST_FAILED",
    fallbackMessage = "요청 처리 중 오류가 발생했습니다",
    fallbackStatusCode = 500,
  }: {
    fallbackError?: string;
    fallbackMessage?: string;
    fallbackStatusCode?: number;
  } = {},
): ApiFailResponse {
  if (typeof error !== "object" || error === null) {
    return {
      message: fallbackMessage,
      statusCode: fallbackStatusCode,
      error: fallbackError,
    };
  }

  const {
    error: errorCode,
    message,
    statusCode,
  } = error as {
    error?: unknown;
    message?: unknown;
    statusCode?: unknown;
  };

  const parsedStatusCode =
    typeof statusCode === "number"
      ? statusCode
      : typeof statusCode === "string"
        ? Number(statusCode)
        : null;

  return {
    message: typeof message === "string" ? message : fallbackMessage,
    statusCode:
      parsedStatusCode !== null && !Number.isNaN(parsedStatusCode)
        ? parsedStatusCode
        : fallbackStatusCode,
    error: typeof errorCode === "string" ? errorCode : fallbackError,
  };
}

function isLikelyNetworkError(error: unknown) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;

  return error instanceof TypeError;
}

async function parseApiResponse<T>(response: Response): Promise<ApiResponse<T>> {
  const text = await response.text();

  if (!text) {
    if (response.ok) {
      return {
        message: response.statusText || "요청이 성공적으로 처리되었습니다.",
        statusCode: response.status || 200,
        data: undefined as T,
      };
    }

    return createFallbackFailResponse(response);
  }

  try {
    return JSON.parse(text) as ApiResponse<T>;
  } catch {
    if (!response.ok) {
      return createFallbackFailResponse(response);
    }

    return {
      message: "서버 응답을 읽지 못했습니다.",
      statusCode: response.status || 500,
      error: "API_RESPONSE_PARSE_FAILED",
    };
  }
}

// ApiEndpointRequest(조건부 타입을 섞은 교집합)를 런타임 모양으로 넓힌다. 보내는 값은 그대로다
function toRequestOptions<P extends ApiPath, M extends ApiHttpMethod<P>>(
  options: ApiEndpointRequest<P, M>,
): RequestOptions {
  return options as RequestOptions;
}

async function requestAppApi(options: RequestOptions): Promise<ApiResponse<unknown>> {
  const screen = captureScreenRequestScope();
  if (!isNativeApp()) {
    return {
      message: "앱 WebView 환경에서만 API 요청이 가능합니다.",
      statusCode: 500,
      error: "APP_BRIDGE_UNAVAILABLE",
    };
  }

  const { timeoutMs, ...payload } = options;
  try {
    const response = await requestToApp<ApiResponse<unknown>>(payload, { timeoutMs });
    screen.assertActive();
    return response;
  } catch (error) {
    if (isRequestAbortError(error)) throw error;
    return createApiFailResponseFromUnknown(error, {
      fallbackError: "APP_API_REQUEST_FAILED",
      fallbackMessage: "앱 API 요청 실패",
    });
  }
}

async function requestWebApi(
  options: RequestOptions,
  webOptions?: WebRequestOptions,
): Promise<ApiResponse<unknown>> {
  const { endpoint, method, body, params, timeoutMs } = options;
  const url = new URL(`${API_BASE_URL}${endpoint}`);
  const bearerToken = webOptions?.bearerToken;
  appendParams(url, params);

  const headers = new Headers({
    Accept: "application/json",
  });

  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  if (bearerToken) {
    headers.set("Authorization", `Bearer ${bearerToken}`);
  }

  const abortController = timeoutMs && timeoutMs > 0 ? new AbortController() : null;
  const timeoutId = abortController
    ? window.setTimeout(() => {
        abortController.abort();
      }, timeoutMs)
    : null;

  try {
    const response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: abortController?.signal,
    });

    return await parseApiResponse<unknown>(response);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return {
        message: "요청 시간이 초과되었습니다.",
        statusCode: 408,
        error: "REQUEST_TIMEOUT",
      };
    }

    if (isLikelyNetworkError(error)) {
      return {
        message: "서버에 연결할 수 없습니다.",
        statusCode: 503,
        error: "NETWORK_ERROR",
      };
    }

    return createApiFailResponseFromUnknown(error, {
      fallbackError: "WEB_API_REQUEST_FAILED",
      fallbackMessage: "요청 처리 중 오류가 발생했습니다",
    });
  } finally {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
    }
  }
}

export class AppApiError extends Error {
  statusCode: number;
  error: string;
  // 오류 문구 표에 있는 문구. 표에 없으면 비어 있고 message는 기본 문구가 된다
  userMessage?: string;
  // 서버가 보낸 원문. 화면에는 내지 않고 기록에만 남긴다
  serverMessage: string;

  constructor(payload: ApiFailResponse) {
    const userMessage = resolveApiErrorMessage(payload);
    super(userMessage ?? API_ERROR_MESSAGE.DEFAULT);
    this.name = "AppApiError";
    this.statusCode = payload.statusCode;
    this.error = payload.error;
    this.userMessage = userMessage;
    this.serverMessage = payload.message;
  }
}

type ApiErrorToastContent = {
  title: string;
  description?: string;
};

// 오류 문구 표에 있는 오류는 그 문구로, 없으면 화면마다 정한 실패 문구로 알린다
export function resolveApiErrorToast(
  error: unknown,
  fallback: ApiErrorToastContent,
): ApiErrorToastContent {
  if (error instanceof AppApiError && error.userMessage) return { title: error.userMessage };
  return fallback;
}

export function toAppApiError(
  error: unknown,
  fallbackMessage = "요청 처리 중 오류가 발생했습니다",
  fallbackError = "API_REQUEST_FAILED",
) {
  if (error instanceof AppApiError) {
    return error;
  }

  return new AppApiError(
    createApiFailResponseFromUnknown(error, {
      fallbackError,
      fallbackMessage,
    }),
  );
}

function resolveApiData<T>(response: ApiResponse<T>): T {
  if (!isApiSuccess(response)) {
    throw new AppApiError(response);
  }

  return response.data;
}

// 아래 공개 함수의 응답 타입은 생성 타입(문서)을 믿는다. 런타임 검증은 하지 않는다
export function appApi<P extends ApiPath, M extends ApiHttpMethod<P>>(
  options: ApiEndpointRequest<P, M>,
): Promise<ApiResponse<ApiEndpointData<P, M>>> {
  return requestAppApi(toRequestOptions(options)) as Promise<
    ApiResponse<ApiEndpointData<P, M>>
  >;
}

export function webApi<P extends ApiPath, M extends ApiHttpMethod<P>>(
  options: ApiEndpointRequest<P, M>,
  webOptions?: WebRequestOptions,
): Promise<ApiResponse<ApiEndpointData<P, M>>> {
  return requestWebApi(toRequestOptions(options), webOptions) as Promise<
    ApiResponse<ApiEndpointData<P, M>>
  >;
}

export async function appApiData<P extends ApiPath, M extends ApiHttpMethod<P>>(
  options: ApiEndpointRequest<P, M>,
): Promise<ApiEndpointData<P, M>> {
  const response = await appApi(options);
  return resolveApiData(response);
}

export async function webApiData<P extends ApiPath, M extends ApiHttpMethod<P>>(
  options: ApiEndpointRequest<P, M>,
  webOptions?: WebRequestOptions,
): Promise<ApiEndpointData<P, M>> {
  const response = await webApi(options, webOptions);
  return resolveApiData(response);
}

export function platformApi<P extends ApiPath, M extends ApiHttpMethod<P>>(
  options: ApiEndpointRequest<P, M>,
  webOptions?: WebRequestOptions,
): Promise<ApiResponse<ApiEndpointData<P, M>>> {
  return isNativeApp() ? appApi(options) : webApi(options, webOptions);
}

export async function platformApiData<P extends ApiPath, M extends ApiHttpMethod<P>>(
  options: ApiEndpointRequest<P, M>,
  webOptions?: WebRequestOptions,
): Promise<ApiEndpointData<P, M>> {
  const response = await platformApi(options, webOptions);
  return resolveApiData(response);
}
