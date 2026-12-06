import { appApiData } from "@/shared/api/apiClient";
import type { SearchMenuRequestDto } from "@/shared/api/types/api.dto";
import type { RegisterMenuListRequestDto } from "@/shared/api/types/api.request.dto";

export async function postMealSearch({ input, limit, cursor }: SearchMenuRequestDto) {
  const body: SearchMenuRequestDto = {
    input,
    limit,
    ...(cursor === undefined || cursor === null ? {} : { cursor }),
  };

  const response = await appApiData({
    endpoint: "/home/search",
    method: "POST",
    body,
  });

  return response;
}

export async function getFrequentlyRecordedMenus() {
  const response = await appApiData({
    endpoint: "/home/frequentlyRecordedMenus",
    method: "POST",
  });

  return response;
}

export async function getRegisteredMenus({ limit, cursor, input }: RegisterMenuListRequestDto) {
  const normalizedInput = input?.trim();
  const body: RegisterMenuListRequestDto = {
    limit,
    ...(cursor === undefined ? {} : { cursor }),
    ...(normalizedInput ? { input: normalizedInput } : {}),
  };

  const response = await appApiData({
    endpoint: "/home/registeredMenus",
    method: "POST",
    body,
  });

  return response;
}

export async function getFolders({ limit, cursor }: { limit: number; cursor?: number | null }) {
  const body = { limit, cursor };
  const response = await appApiData({
    endpoint: "/home/folders",
    method: "POST",
    body,
  });

  return response;
}

export async function getRecentMenus() {
  const response = await appApiData({
    method: "POST",
    endpoint: "/home/recentMenus",
  });

  return response;
}
