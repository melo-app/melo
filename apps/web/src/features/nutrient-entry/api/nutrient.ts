import type { ApiRequestBody } from "@melo/api-types";

import { appApiData } from "@/shared/api/apiClient";
import type { MenuNutrientFieldKey, RegisterMenuRequestDto } from "@/shared/api/types/api.dto";

export type RegisterManualMenuPayload = Omit<RegisterMenuRequestDto, MenuNutrientFieldKey> &
  NullableNutrientPayload;

type NullableNutrientPayload = Record<MenuNutrientFieldKey, number | null>;

const END_POINT = {
  NUTRIENT_REGISTER: "/home/registerMenu",
  NUTRIENT_MODIFY: "/home/modifyMenu",
} as const;

// 생성 타입은 영양값을 필수 number로 적지만 서버 검증은 @IsOptional이라 null을 보낼 수 있다(#27 이슈 기록)
export async function registerMenu(form: RegisterManualMenuPayload) {
  const response = await appApiData({
    endpoint: END_POINT.NUTRIENT_REGISTER,
    method: "POST",
    body: form as ApiRequestBody<typeof END_POINT.NUTRIENT_REGISTER, "post">,
  });

  return response.id;
}

export async function modifyNutrient(body: RegisterManualMenuPayload & { id: number }) {
  const response = await appApiData({
    endpoint: END_POINT.NUTRIENT_MODIFY,
    method: "POST",
    body: body as ApiRequestBody<typeof END_POINT.NUTRIENT_MODIFY, "post">,
  });

  return response;
}
