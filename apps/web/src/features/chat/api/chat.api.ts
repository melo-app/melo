import type { Schema } from "@melo/api-types";

import { appApiData } from "@/shared/api/apiClient";
import type { NutritionLabelMenuRegisterRequestDto } from "@/shared/api/types/api.request.dto";
import type {
  ChatHistoryResponseDto,
  ChatRecommendResponseDto,
} from "@/shared/api/types/api.response.dto";

// 채팅 응답을 웹 union으로 좁히는 곳(toChatResponse·toChatHistory, 이 파일에만 둔다. 사진 업로드 API도 toChatResponse를 쓴다).
// 생성 타입은 chat_category가 string이고, 채팅 기록 response_payload는 자유 형식 객체라(#24 결정)
// 화면이 chat_category로 갈라 쓰려면 웹이 정의한 union이 필요하다. 값은 바꾸지 않고 검증도 하지 않는다.
// toChatResponse는 `unknown`을 거치지 않고 바로 캐스트해 두 타입이 아예 겹치지 않으면 TS가 오류를 낸다(최소한의 검사).
// toChatHistory는 생성 타입의 response_payload가 `{ [key: string]: unknown }`이라 바로 캐스트할 수 없어 `unknown`을 거친다.
type GeneratedChatResponse =
  | Schema<"ChatRecommendResponseDto">
  | Schema<"ChatFoodImageFeedbackResponseDto">
  | Schema<"ChatNutritionLabelFeedbackResponseDto">;

export function toChatResponse<T extends ChatRecommendResponseDto = ChatRecommendResponseDto>(
  data: GeneratedChatResponse,
): T {
  return data as T;
}

function toChatHistory(data: Schema<"ChatHistoryResponseDto">): ChatHistoryResponseDto {
  return data as unknown as ChatHistoryResponseDto;
}

export async function getChatHistory() {
  const response = await appApiData({
    endpoint: "/chat/history",
    method: "GET",
  });

  return toChatHistory(response);
}

export async function sendMessage({ input }: { input: string }) {
  const response = await appApiData({
    endpoint: "/chat/recommend",
    method: "POST",
    body: { input },
    timeoutMs: 5 * 60 * 1000,
  });
  return toChatResponse(response);
}

export async function getPersonalizedManagement() {
  const response = await appApiData({
    endpoint: "/chat/personalized-management",
    method: "POST",
    timeoutMs: 5 * 60 * 1000,
  });
  return toChatResponse(response);
}

export async function getMealFeedback(date: string) {
  const response = await appApiData({
    endpoint: "/chat/meal-feedback",
    method: "POST",
    body: { date },
    timeoutMs: 5 * 60 * 1000,
  });
  return toChatResponse(response);
}

export async function registerMenuByNutritionLabelImageFeedback({
  body,
}: {
  body: NutritionLabelMenuRegisterRequestDto;
}) {
  const response = await appApiData({
    endpoint: "/chat/nutrition-label-feedback/register-menu",
    method: "POST",
    body,
  });

  return response;
}

export async function parseMenusFromText({ input }: { input: string }) {
  const response = await appApiData({
    endpoint: "/chat/meal-record/parse",
    method: "POST",
    body: { text: input },
  });

  return response;
}

export async function searchMenu({ text }: { text: string }) {
  const response = await appApiData({
    endpoint: "/chat/menu/search",
    method: "POST",
    body: { text },
  });

  return response;
}

export async function getManagementPatternAnalysis() {
  const response = await appApiData({
    endpoint: "/chat/management-pattern-analysis",
    method: "POST",
    timeoutMs: 5 * 60 * 1000,
  });
  return toChatResponse(response);
}
