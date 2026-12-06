import type { Schema } from "@melo/api-types";

import { appApiData } from "@/shared/api/apiClient";

const END_POINT = {
  GET_PROFILE: "/profile/getProfile",
  UPDATE_GENDER: "/profile/updateGender",
  UPDATE_BIRTH_YEAR: "/profile/updateBirthYear",
  UPDATE_HEIGHT: "/profile/updateHeight",
  UPDATE_WEIGHT: "/profile/updateWeight",
  UPDATE_ACTIVITY: "/profile/updateActivity",
  UPDATE_GOAL: "/profile/updateGoal",
  UPDATE_TARGET_WEIGHT: "/profile/updateTargetWeight",
  UPDATE_TARGET_CALORIES: "/profile/updateTargetCalories",
  UPDATE_TARGET_RATIO: "/profile/updateTargetRatio",
  UPDATE_NICKNAME: "/profile/updateNickname",
  GET_USER_GOAL_SNAPSHOT: "/profile/getUserGoalSnapshot",
} as const;

export async function getProfile() {
  const response = appApiData({
    endpoint: END_POINT.GET_PROFILE,
    method: "GET",
  });

  return response;
}

// 프로필 수정 API는 경로마다 요청 본문이 달라서 각 함수가 직접 부른다(응답은 모두 ProfileResponseDto)
// gender·activity·goal: 서버 DTO는 선택지 값(0 | 1 등)만 받는다. 웹 초안 타입(GoalEditDraft)은 number이고
// 값은 화면 선택지(goalEdit.model의 GENDER·ACTIVITY·GOAL)에서만 오므로 경계에서 타입만 맞춘다
export function updateGender(gender: number) {
  return appApiData({
    endpoint: END_POINT.UPDATE_GENDER,
    method: "POST",
    body: { gender: gender as Schema<"UpdateGenderRequestDto">["gender"] },
  });
}

export function updateBirthYear(birthYear: number) {
  return appApiData({
    endpoint: END_POINT.UPDATE_BIRTH_YEAR,
    method: "POST",
    body: { birthYear },
  });
}

export function updateHeight(height: number) {
  return appApiData({ endpoint: END_POINT.UPDATE_HEIGHT, method: "POST", body: { height } });
}

export function updateWeight(weight: number) {
  return appApiData({ endpoint: END_POINT.UPDATE_WEIGHT, method: "POST", body: { weight } });
}

export function updateActivity(activity: number) {
  return appApiData({
    endpoint: END_POINT.UPDATE_ACTIVITY,
    method: "POST",
    body: { activity: activity as Schema<"UpdateActivityRequestDto">["activity"] },
  });
}

export function updateGoal(goal: number) {
  return appApiData({
    endpoint: END_POINT.UPDATE_GOAL,
    method: "POST",
    body: { goal: goal as Schema<"UpdateGoalRequestDto">["goal"] },
  });
}

export function updateTargetWeight(targetWeight: number) {
  return appApiData({
    endpoint: END_POINT.UPDATE_TARGET_WEIGHT,
    method: "POST",
    body: { target_weight: targetWeight },
  });
}

export function updateTargetCalories(targetCalories: number) {
  return appApiData({
    endpoint: END_POINT.UPDATE_TARGET_CALORIES,
    method: "POST",
    body: { target_calories: targetCalories },
  });
}

export function updateTargetRatio(targetRatio: [number, number, number]) {
  return appApiData({
    endpoint: END_POINT.UPDATE_TARGET_RATIO,
    method: "POST",
    body: { target_ratio: targetRatio },
  });
}

export function updateNickName(nickname: string) {
  return appApiData({ endpoint: END_POINT.UPDATE_NICKNAME, method: "POST", body: { nickname } });
}

export function getUserGoalSnapshot(date: string) {
  return appApiData({
    endpoint: END_POINT.GET_USER_GOAL_SNAPSHOT,
    method: "POST",
    body: { date },
  });
}
