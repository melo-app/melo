import type { ApiRequestBody } from "@melo/api-types";

import { webAuthApiData } from "@/features/kakao-web-auth/api/webAuthApi";
import type { GoalEditDraft } from "@/features/profile/goalEdit.model";

const END_POINT = {
  RECOMMEND_CALORIES: "/userAuth/defaltTargetCalories",
  RECOMMEND_NUTRIENT: "/userAuth/defaltRatio",
} as const;

// 입력 중인 초안(GoalEditDraft, 모든 필드 선택)을 그대로 보낸다. 서버 요청 DTO는 필드가 모두 필수라
// 빠진 값이 있으면 400이다(지금 동작 그대로). 타입만 서버 요청 DTO로 맞춘다(#27 이슈 기록)
export function fetchRecommendtargetCalories(payload: GoalEditDraft) {
  return webAuthApiData({
    endpoint: END_POINT.RECOMMEND_CALORIES,
    method: "POST",
    body: payload as ApiRequestBody<typeof END_POINT.RECOMMEND_CALORIES, "post">,
  });
}

export function postRecommendNutrient(payload: GoalEditDraft) {
  return webAuthApiData({
    endpoint: END_POINT.RECOMMEND_NUTRIENT,
    method: "POST",
    body: payload as ApiRequestBody<typeof END_POINT.RECOMMEND_NUTRIENT, "post">,
  });
}
