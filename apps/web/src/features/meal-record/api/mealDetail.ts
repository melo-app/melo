import { appApiData } from "@/shared/api/apiClient";

const END_POINT = {
  MEAL_DETAIL: "/home/menuDetail",
  MEAL_DELETE: "/home/deleteMenu",
} as const;

export async function getMealDetail(menuId: number) {
  const response = await appApiData({
    endpoint: END_POINT.MEAL_DETAIL,
    method: "POST",
    body: { id: menuId },
  });

  return response;
}

export async function deleteMeal(menuId: number) {
  const response = await appApiData({
    endpoint: END_POINT.MEAL_DELETE,
    method: "POST",
    body: { id: menuId },
  });

  return response;
}
