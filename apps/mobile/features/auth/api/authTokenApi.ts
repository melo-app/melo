import axios from "axios";
import { saveTokens } from "@/features/auth/store/tokenStore";
import { postApi } from "@/src/shared/api/apiClient";
import { API_BASE_URL, postPublicApi } from "@/src/shared/api/publicApi";

// 관리자 로그인 타입은 손으로 쓴 정의다. 백엔드 POST /adminAuth/signin은 비활성화되어
// 항상 403(ForbiddenException)을 돌려주므로 생성 타입에는 성공 응답이 없다(ApiData가 never).
// 화면 정리는 별도 이슈 후보(이슈 #28 "## 결정" 3).
export type AdminSignInRequest = {
  adminId: string;
  email: string;
};

export type AdminSignInUser = {
  id: number;
  nickname: string;
  email: string;
  platform: string;
  role: string;
};

export type AdminSignInResult = {
  accessToken: string;
  refreshToken: string;
  user?: AdminSignInUser;
};

type AdminSignInApiResponse = {
  data?: AdminSignInResult;
} & Partial<AdminSignInResult>;

export async function exchangeKakaoCodeForToken(code: string) {
  const res = await postPublicApi("/userAuth/kakao/callback", null, {
    params: { code },
    headers: {
      Accept: "application/json",
    },
  });

  const tokenData = res.data.data;

  await saveTokens({
    accessToken: tokenData.accessToken,
    refreshToken: tokenData.refreshToken,
  });

  return;
}

export async function signInAdmin(payload: AdminSignInRequest): Promise<AdminSignInResult> {
  const response = await axios.post<AdminSignInApiResponse>(`${API_BASE_URL}/adminAuth/signin`, payload, {
    headers: {
      Accept: "application/json",
    },
  });

  const tokenData = response.data.data ?? response.data;

  if (!tokenData.accessToken || !tokenData.refreshToken) {
    throw new Error("관리자 로그인 실패: 응답에 accessToken 또는 refreshToken이 없습니다.");
  }

  return {
    accessToken: tokenData.accessToken,
    refreshToken: tokenData.refreshToken,
    user: tokenData.user,
  };
}

export async function signOut(refreshToken: string) {
  const response = await postApi("/commonAuth/signout", {
    refreshToken,
  });

  return response.data;
}
