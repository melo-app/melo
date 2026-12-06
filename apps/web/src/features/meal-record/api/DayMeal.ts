import type { ApiRequestBody } from "@melo/api-types";

import { appApiData } from "@/shared/api/apiClient";
import type {
  DeleteMealRequestDto,
  RegisterMealRequestDto,
} from "@/shared/api/types/api.request.dto";

const END_POINT = {
  MEAL_REGISTER: "/home/registerMeal",
  MEAL_DELETE: "/home/deleteMeal",
} as const;

export async function postTodayMealRecordRegister(body: RegisterMealRequestDto) {
  const response = await appApiData({
    endpoint: END_POINT.MEAL_REGISTER,
    method: "POST",
    // 생성 타입은 image를 필수로 적지만 서버 검증은 @IsOptional이라 생략할 수 있다(#27 이슈 기록)
    body: body as ApiRequestBody<typeof END_POINT.MEAL_REGISTER, "post">,
  });

  return response;
}

export async function deleteTodayMealRecord(body: DeleteMealRequestDto) {
  await appApiData({
    endpoint: END_POINT.MEAL_DELETE,
    method: "POST",
    body,
  });
}
