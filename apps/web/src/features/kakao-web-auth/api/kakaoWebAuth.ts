import { API_BASE_URL, AppApiError, webApiData } from "@/shared/api/apiClient";
import { type ApiFailResponse } from "@/shared/api/types/apiResponse.types";

import { getWebAuthAccessToken, setWebAuthAccessToken } from "./webAuthApi";

const END_POINT = {
  KAKAO_WEB_LOGIN: "/userAuth/kakao/web",
  KAKAO_WEB_CALLBACK: "/userAuth/kakao/web/callback",
  HAS_USER_INFO: "/userAuth/hasUserInfo",
} as const;

export class KakaoWebAuthApiError extends Error {
  statusCode: number;
  error: string;

  constructor(payload: ApiFailResponse) {
    super(payload.message);
    this.name = "KakaoWebAuthApiError";
    this.statusCode = payload.statusCode;
    this.error = payload.error;
  }
}

// 카카오 웹 로그인 요청의 AppApiError를 KakaoWebAuthApiError로 바꾼다
async function withKakaoWebAuthError<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof AppApiError) {
      throw new KakaoWebAuthApiError({
        message: error.message,
        statusCode: error.statusCode,
        error: error.error,
      });
    }

    throw error;
  }
}

export function redirectToKakaoWebLogin() {
  window.location.assign(`${API_BASE_URL}${END_POINT.KAKAO_WEB_LOGIN}`);
}

export async function exchangeKakaoWebCodeForToken(code: string) {
  const response = await withKakaoWebAuthError(
    webApiData(
      {
        endpoint: END_POINT.KAKAO_WEB_CALLBACK,
        method: "POST",
        params: { code },
      },
      { bearerToken: undefined },
    ),
  );

  setWebAuthAccessToken(response.accessToken);
  return response;
}

export async function postHasUserInfo() {
  const hasUserInfo = await withKakaoWebAuthError(
    webApiData(
      {
        endpoint: END_POINT.HAS_USER_INFO,
        method: "POST",
      },
      { bearerToken: getWebAuthAccessToken() },
    ),
  );

  return hasUserInfo;
}
