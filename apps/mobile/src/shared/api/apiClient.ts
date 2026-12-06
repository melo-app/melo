import {
  clearTokens,
  loadAccessToken,
  loadRefreshToken,
  saveTokens,
} from "@/features/auth/store/tokenStore";
import { emitAuthExpired } from "@/src/shared/auth/authSessionEvents";
import { Tokens } from "@/features/auth/types";
import {
  API_BASE_URL,
  postPublicApi,
  toAxiosPostArgs,
  type ApiPostArgs,
  type ApiPostPath,
  type ApiPostResponse,
} from "@/src/shared/api/publicApi";
import { create, AxiosError, AxiosRequestConfig } from "axios";

export const apiClient = create({
  baseURL: API_BASE_URL,
});

/**
 * apiClient(요청마다 Bearer 토큰, 401이면 재발급 후 한 번 재시도)로 POST한다.
 * endpoint 문자열에서 body·query·응답 타입이 정해진다(publicApi.ts).
 */
export function postApi<P extends ApiPostPath>(endpoint: P, ...args: ApiPostArgs<P>) {
  const [body, config] = toAxiosPostArgs<P>(args);
  return apiClient.post<ApiPostResponse<P>>(endpoint, body, config);
}

apiClient.interceptors.request.use(async (config) => {
  const accessToken = await loadAccessToken();
  if (accessToken) {
    config.headers = config.headers ?? {};
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  return config;
});

async function reissueTokens(): Promise<Tokens> {
  const refreshToken = await loadRefreshToken();
  if (!refreshToken) {
    throw new Error("No refresh token available");
  }

  const response = await postPublicApi("/commonAuth/refresh", {
    refreshToken,
  });

  // 계약상 항상 래퍼 안 data에 온다. `?? response.data`는 래퍼 없는 옛 형식 대비 대체 경로로,
  // 동작을 바꾸지 않으려고 유지한다. 캐스팅은 그 경우만 가정한 것이다(data가 null이면 래퍼가 들어와
  // 토큰이 없으므로 아래 검사에서 실패한다). 이 값을 토큰 검사 없이 쓰지 않는다
  const tokenData: Partial<Tokens> | undefined =
    response.data?.data ?? (response.data as Partial<Tokens> | undefined);

  if (!tokenData?.accessToken || !tokenData?.refreshToken) {
    throw new Error("토큰 발급 실패: 응답에 accessToken 또는 refreshToken이 없습니다.");
  }

  await saveTokens({
    accessToken: tokenData.accessToken,
    refreshToken: tokenData.refreshToken,
  });

  return {
    accessToken: tokenData.accessToken,
    refreshToken: tokenData.refreshToken,
  };
}

type RetryConfig = AxiosRequestConfig & { _retry?: boolean };

let tokenRefreshPromise: Promise<Tokens> | null = null;

async function clearSessionAndNotify() {
  await clearTokens();
  emitAuthExpired();
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as RetryConfig | undefined;

    if (!originalRequest) throw error;

    const status = error.response?.status;

    if (status !== 401) throw error;

    if (originalRequest.url?.includes(`${"commonAuth/refresh"}`)) {
      await clearSessionAndNotify();
      throw new Error("refresh token 재발급 요청 인증 실패", { cause: error });
    }

    if (originalRequest._retry) {
      await clearSessionAndNotify();
      throw new Error("원래 요청을 새 토큰으로 다시 보냈지만 401 발생", { cause: error });
    }

    originalRequest._retry = true; // 재시도 플래그 설정

    try {
      if (!tokenRefreshPromise) {
        tokenRefreshPromise = reissueTokens().finally(() => {
          tokenRefreshPromise = null;
        });
      }

      const newTokens = await tokenRefreshPromise!;

      originalRequest.headers = originalRequest.headers ?? {};
      originalRequest.headers.Authorization = `Bearer ${newTokens.accessToken}`;

      return apiClient.request(originalRequest);
    } catch (refreshErr) {
      await clearSessionAndNotify();
      throw refreshErr;
    }
  },
);
