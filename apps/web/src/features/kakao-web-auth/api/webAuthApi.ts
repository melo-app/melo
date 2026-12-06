import { platformApiData } from "@/shared/api/apiClient";
import type {
  ApiEndpointData,
  ApiEndpointRequest,
  ApiHttpMethod,
  ApiPath,
} from "@/shared/api/types/apiEndpoint.types";

let webAuthAccessToken: string | null = null;

export function setWebAuthAccessToken(accessToken: string) {
  webAuthAccessToken = accessToken;
}

export function clearWebAuthAccessToken() {
  webAuthAccessToken = null;
}

export function getWebAuthAccessToken() {
  return webAuthAccessToken;
}

export function webAuthApiData<P extends ApiPath, M extends ApiHttpMethod<P>>(
  options: ApiEndpointRequest<P, M>,
): Promise<ApiEndpointData<P, M>> {
  return platformApiData(options, {
    bearerToken: webAuthAccessToken,
  });
}
