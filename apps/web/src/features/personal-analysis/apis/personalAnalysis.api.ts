import { appApiData } from "@/shared/api/apiClient";
import type {
  RecentAnalysisMode,
  RecentAnalysisRequestDto,
} from "@/shared/api/types/api.request.dto";
import type { RecentAnalysisByMode } from "@/shared/api/types/api.response.dto";

export async function getPersonalAnalysisBymode<M extends RecentAnalysisMode>(
  body: RecentAnalysisRequestDto<M>,
) {
  const response = await appApiData({
    method: "POST",
    endpoint: "/home/recent30DaysAnalysis",
    body,
  });

  // 생성 타입은 모든 mode의 값 필드를 선택 필드로 가진 항목이다. 요청한 mode의 필드만 오므로 mode별 웹 타입으로 좁힌다(값은 그대로)
  return response as RecentAnalysisByMode[M][];
}
