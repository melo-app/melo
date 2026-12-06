import { loadRefreshToken } from "@/features/auth/store/tokenStore";
import { apiClient } from "@/src/shared/api/apiClient";
import { CanceledError } from "axios";
import type { ApiRequestBody } from "@melo/api-types";
import type { BridgeRequestPayload } from "./bridge.types";

// 웹이 보내는 endpoint·body는 실행 중에 정해지고 옛 웹 캐시도 보내므로 타입을 좁히지 않는다.
// 앱이 직접 만드는 signout body만 생성 타입으로 검사한다(이슈 #28 "## 결정" 4).
const SIGN_OUT_ENDPOINT = "/commonAuth/signout";
type SignOutRequestBody = ApiRequestBody<typeof SIGN_OUT_ENDPOINT, "post">;

function assertAllowedBridgeRequest(endpoint: string, method: BridgeRequestPayload["method"]) {
  if (!endpoint.startsWith("/") || endpoint.startsWith("//")) {
    throw new Error("브리지 요청은 앱 내부 상대 경로만 허용합니다.");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function resolveRequestBody(payload: BridgeRequestPayload) {
  if (payload.endpoint !== SIGN_OUT_ENDPOINT) {
    return payload.body;
  }

  const refreshToken = await loadRefreshToken();

  if (!refreshToken) {
    throw new Error("로그아웃을 위한 refreshToken이 없습니다.");
  }

  const baseBody = isRecord(payload.body) ? payload.body : {};

  // 웹이 보낸 body 키는 그대로 두고 refreshToken만 앱이 채운다
  const signOutBody: Record<string, unknown> & SignOutRequestBody = {
    ...baseBody,
    refreshToken,
  };

  return signOutBody;
}

export async function requestFromWeb(payload: BridgeRequestPayload, signal?: AbortSignal) {
  if (signal?.aborted) throw new CanceledError();
  const { endpoint, method, params } = payload;

  assertAllowedBridgeRequest(endpoint, method);
  const body = await resolveRequestBody(payload);
  if (signal?.aborted) throw new CanceledError();

  const response = await apiClient.request({
    url: endpoint,
    method,
    params,
    data: body,
    signal,
  });

  return response.data;
}
