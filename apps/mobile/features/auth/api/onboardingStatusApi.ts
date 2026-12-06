import { postApi } from "@/src/shared/api/apiClient";

export async function postHasUserInfo() {
  const response = await postApi("/userAuth/hasUserInfo");

  return response.data.data;
}
