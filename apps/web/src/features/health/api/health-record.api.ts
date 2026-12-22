import type { ApiRequestBody } from "@melo/api-types";

import { appApiData } from "@/shared/api/apiClient";
import type {
  DeleteWorkoutRecordRequestDto,
  ReplaceWorkoutRecordsRequestDto,
  SearchWorkoutRequestDto,
  UpsertWorkoutRecordRequestDto,
} from "@/shared/api/types/api.request.dto";

export async function getTodayWorkoutRecord(date: string) {
  const response = await appApiData({
    method: "POST",
    endpoint: "/home/getWorkoutRecord",
    body: { date },
  });

  return response;
}

export async function deleteTodayWorkoutRecord(body: DeleteWorkoutRecordRequestDto) {
  await appApiData({
    method: "POST",
    endpoint: "/home/deleteWorkoutRecord",
    // 생성 타입은 workout_id를 필수로 적지만 서버 검증은 @IsOptional이라 생략할 수 있다(#27 이슈 기록)
    body: body as ApiRequestBody<"/home/deleteWorkoutRecord", "post">,
  });
}

// 하루 운동을 보낸 목록과 순서로 한 번에 바꾼다. 실패하면 서버가 원래 기록을 그대로 둔다
export async function replaceWorkoutRecords(body: ReplaceWorkoutRecordsRequestDto) {
  await appApiData({
    method: "POST",
    endpoint: "/home/workout/replace",
    body: body as ApiRequestBody<"/home/workout/replace", "post">,
  });
}

export async function getSearchWorkout(body: SearchWorkoutRequestDto) {
  const response = await appApiData({
    method: "POST",
    endpoint: "/home/searchWorkout",
    body,
  });

  return response;
}

export async function getWorkoutDetail(workoutId: number) {
  const response = await appApiData({
    method: "POST",
    endpoint: "/home/workout/detail",
    body: { workout_id: workoutId },
  });

  return response;
}

export async function upsertWorkoutRecord(body: UpsertWorkoutRecordRequestDto) {
  const response = await appApiData({
    method: "POST",
    endpoint: "/home/registerWorkout",
    body,
  });

  return response;
}
