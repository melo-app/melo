import { appApiData } from "@/shared/api/apiClient";
import type {
  RestaurantBrandsRequestDto,
  RestaurantDetailRequestDto,
  RestaurantSearchRequestDto,
} from "@/shared/api/types/api.request.dto";

export function searchRestaurants(body: RestaurantSearchRequestDto) {
  return appApiData({
    endpoint: "/restaurant/search",
    method: "POST",
    body,
  });
}

export function getRestaurantDetail(body: RestaurantDetailRequestDto) {
  return appApiData({
    endpoint: "/restaurant/detail",
    method: "POST",
    body,
  });
}

export function getRestaurantBrands(body: RestaurantBrandsRequestDto) {
  return appApiData({
    endpoint: "/restaurant/brands",
    method: "POST",
    body,
  });
}
