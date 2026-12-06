import { appApiData } from "@/shared/api/apiClient";

const END_POINT = {
  BRAND_SEARCH: "/home/searchBrand",
} as const;

export async function getBrandSearch(brandName: string) {
  const response = await appApiData({
    endpoint: END_POINT.BRAND_SEARCH,
    method: "POST",
    body: { input: brandName },
  });

  return response;
}
