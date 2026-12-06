import type { CalendarViewMode } from "@/features/calendar/types/calendar.types";
import { appApiData } from "@/shared/api/apiClient";
import type { MonthlyCalendarRequestDto } from "@/shared/api/types/api.request.dto";
import type { MonthlyCalendarResponseDto } from "@/shared/api/types/api.response.dto";

const END_POINT = {
  MEAL_RECORDED_DATES: "/home/getMealRecordedDates",
} as const;

interface MealRecordedDatesRequestDto {
  startDate: string;
  endDate: string;
}

export async function getMealRecordedDates(body: MealRecordedDatesRequestDto) {
  const response = await appApiData({
    endpoint: END_POINT.MEAL_RECORDED_DATES,
    method: "POST",
    body,
  });

  return response["recorded-dates"];
}

export async function getMonthlyCalendarMode<M extends CalendarViewMode>(
  body: MonthlyCalendarRequestDto<M>,
) {
  const response = await appApiData({
    endpoint: "/home/monthlyCalendar",
    method: "POST",
    body,
  });

  // 생성 타입은 모든 mode의 값 필드를 선택 필드로 가진 항목이다. 요청한 mode의 필드만 오므로 mode별 웹 타입으로 좁힌다(값은 그대로)
  return response as MonthlyCalendarResponseDto<M>[];
}
