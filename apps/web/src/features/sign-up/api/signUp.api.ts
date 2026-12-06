import type { ApiRequestBody } from "@melo/api-types";

import { webAuthApiData } from "@/features/kakao-web-auth/api/webAuthApi";
import type { UserInfoRequest } from "@/features/sign-up/types/signUp.type";

export function postRegisterUserInfo(payload: UserInfoRequest) {
  return webAuthApiData({
    endpoint: "/userAuth/registerUserInfo",
    method: "POST",
    // 서버 DTO는 gender·activity·goal을 선택지 값(0 | 1 등)으로 받는다. 웹 타입은 number이고
    // 값은 가입 화면 선택지(goalEdit.model의 GENDER·ACTIVITY·GOAL)에서만 오므로 경계에서 타입만 맞춘다
    body: payload as ApiRequestBody<"/userAuth/registerUserInfo", "post">,
  });
}
