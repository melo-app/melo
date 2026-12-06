import { webAuthApiData } from "@/features/kakao-web-auth/api/webAuthApi";

const END_POINT = {
  REGISTER_SUB_CODE: "/profile/registerSubCode",
} as const;

export function registerSubCode(subCode: string) {
  return webAuthApiData({
    endpoint: END_POINT.REGISTER_SUB_CODE,
    method: "POST",
    body: { subCode },
  });
}
