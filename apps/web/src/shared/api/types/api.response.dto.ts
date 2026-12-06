// 응답 DTO 타입. 백엔드 생성 타입(@melo/api-types)의 별칭이다(#27).
// 화면이 쓰는 이름을 유지하려고 이 파일에 모은다. 새 응답 타입이 필요하면 손으로 쓰지 말고 Schema<"…">로 꺼낸다.
// 웹 전용 타입(아래 "웹 전용")만 손으로 쓴다: 생성 타입이 자유 형식이거나 요청 mode에 따라 모양이 달라
// 화면이 더 좁은 타입이 필요한 곳이다.
import type { Schema } from "@melo/api-types";

import {
  CALENDAR_VIEW_MODE,
  type CalendarViewMode,
} from "@/features/calendar/types/calendar.types";

/* ======
 * 유저 인증
 * ====== */
export type UserTokenResponseDto = Schema<"UserTokenResponseDto">;
export type UserInfoResponseDto = Schema<"UserInfoResponseDto">;

/* ======
 * 홈 탭
 * ====== */
export type SearchResponseDto = Schema<"SearchResponseDto">;
export type MenuSimpleResponseDto = Schema<"MenuSimpleResponseDto">;
export type SearchBrandResponseDto = Schema<"SearchBrandResponseDto">;
export type MenuResponseDto = Schema<"MenuResponseDto">;
export type NutritionLabelRecognitionResponseDto = Schema<"NutritionLabelRecognitionResponseDto">;
export type FoodImageRecognitionResponseDto = Schema<"FoodImageRecognitionResponseDto">;
export type MealRecordResponseDto = Schema<"MealRecordResponseDto">;
export type MealResponseDto = Schema<"MealResponseDto">;
export type MealRecordedDatesResponseDto = Schema<"MealRecordedDatesResponseDto">;
export type WeightStepsResponseDto = Schema<"WeightStepsResponseDto">;
export type MenuListResponseDto = Schema<"MenuListResponseDto">;
export type FolderListResponseDto = Schema<"FolderListResponseDto">;
export type FolderListItemResponseDto = Schema<"FolderListItemResponseDto">;
export type FolderDetailResponseDto = Schema<"FolderDetailResponseDto">;
export type RecentMenuResponseDto = Schema<"RecentMenuResponseDto">;

/* ======
 * 채팅
 * ====== */
export type ChatRecommendItemResponseDto = Schema<"ChatRecommendItemResponseDto">;
// 백엔드 이름은 ChatFeedbackResponseDto(메뉴 조합 판단 결과)다. 웹은 채팅 응답 union 이름과 겹쳐 FeedbackItemDto로 부른다
export type FeedbackItemDto = Schema<"ChatFeedbackResponseDto">;
export type ChatFoodImageRecognizedMenuResponseDto = Schema<"ChatFoodImageRecognizedMenuResponseDto">;
export type ChatFeedbackMenuResponseDto = Schema<"ChatFeedbackMenuResponseDto">;
export type ChatUserMenuSearchResponseDto = Schema<"ChatUserMenuSearchResponseDto">;
/** `/chat/meal-record/parse` 응답(식사 기록 후보) */
export type ChatMealRecordParseResponseDto = Schema<"ChatMealRecordParseResponseDto">;

/* ======
 * 프로필
 * ====== */
export type ProfileResponseDto = Schema<"ProfileResponseDto">;
export type UserGoalSnapshotResponseDto = Schema<"UserGoalSnapshotResponseDto">;

/* ======
 * 운동
 * ====== */
export type WorkoutRecordResponseDto = Schema<"WorkoutRecordResponseDto">;
export type WorkoutRecordItemResponseDto = Schema<"WorkoutRecordItemResponseDto">;
export type WorkoutRecordSetResponseDto = Schema<"WorkoutRecordSetResponseDto">;
export type WorkoutSearchResponseDto = Schema<"WorkoutSearchResponseDto">;
export type WorkoutSearchItemResponseDto = Schema<"WorkoutSearchItemResponseDto">;
export type WorkoutDetailResponseDto = Schema<"WorkoutDetailResponseDto">;
export type WorkoutIdResponseDto = Schema<"WorkoutIdResponseDto">;

/* ======
 * 월경 기록
 * ====== */
export type MenstrualRecordsResponseDto = Schema<"MenstrualRecordsResponseDto">;
export type MenstrualDateRangeResponseDto = Schema<"MenstrualDateRangeResponseDto">;

/* ======
 * 물 섭취 기록
 * ====== */
export type WaterIntakeResponseDto = Schema<"WaterIntakeResponseDto">;

/* ======
 * 식당 탭
 * ====== */
export type RestaurantSearchResponseDto = Schema<"RestaurantSearchResponseDto">;
export type RestaurantSummaryResponseDto = Schema<"RestaurantSummaryResponseDto">;
export type RestaurantDetailResponseDto = Schema<"RestaurantDetailResponseDto">;
export type RestaurantMenuResponseDto = Schema<"RestaurantMenuResponseDto">;
export type RestaurantBrandsResponseDto = Schema<"RestaurantBrandsResponseDto">;
export type RestaurantBrandPlaceResponseDto = Schema<"RestaurantBrandPlaceResponseDto">;

/* =================================================================
 * 웹 전용 (생성 타입을 화면에 맞게 좁힌 타입. 값은 생성 타입 그대로다)
 * ================================================================= */

/* ------ 캘린더: `/home/monthlyCalendar`. 생성 타입은 모든 mode의 값을 선택 필드로 가진다 ------ */
export type MonthlyCalendarResponseDto<M extends CalendarViewMode = CalendarViewMode> = {
  date: string;
} & MonthlyCalendarValueByMode[M];

interface MonthlyCalendarValueByMode {
  [CALENDAR_VIEW_MODE.MEAL_INTAKE]: { calories?: number };
  [CALENDAR_VIEW_MODE.WORKOUT_RECORD]: { burned_calories?: number };
  [CALENDAR_VIEW_MODE.BODY_WEIGHT]: { weight?: number };
  [CALENDAR_VIEW_MODE.WATER_RECORD]: { water_intake?: number };
}

/* ------ 분석 탭: `/home/recent30DaysAnalysis`. 생성 타입(RecentAnalysisResponseDto)은 모든 mode의 값을 선택 필드로 가진다 ------ */
interface RecentAnalysisBase {
  date: string;
}
interface IntakeAnalysis extends RecentAnalysisBase {
  intake_calories: number; //하루 섭취 칼로리
}
interface WeightAnalysis extends RecentAnalysisBase {
  weight: number; //기록 체중
}
interface BurnedAnalysis extends RecentAnalysisBase {
  total_burned_calories: number; //걸음과 운동을 합산한 하루 총 소모 칼로리
  steps_burned_calories: number; //기록된 걸음 수를 기준으로 추정한 소모 칼로리
  workout_burned_calories: number; //기록된 운동으로 소모한 칼로리
}
interface DeficitAnalysis extends RecentAnalysisBase {
  calorie_deficit: number; //섭취 칼로리 -(기초대사량 + 걸음, 운동으로 소모한 칼로리)
}

/** 요청 mode별 분석 항목. `RecentAnalysisByMode[mode][]`로 쓴다 */
export interface RecentAnalysisByMode {
  intake: IntakeAnalysis;
  weight: WeightAnalysis;
  burned: BurnedAnalysis;
  deficit: DeficitAnalysis;
}

/* ------ 채팅 응답 ------
 * 생성 타입은 chat_category가 string이고 채팅 기록의 response_payload는 자유 형식 객체다(#24 결정).
 * 화면은 chat_category로 갈라 쓰므로 웹이 union을 정의한다. 채팅 API·기록 응답을 이 타입으로 좁히는 곳은
 * features/chat/api/chat.api.ts 한 곳이다.
 */
export type ChatRecommendResponseDto =
  | ChatRecommendationResponseDto
  | ChatFeedbackResponseDto
  | ChatNutritionLabelFeedbackResponseDto
  | ChatNutritionLabelMenuRegisteredResponseDto
  | ChatGeneralResponseDto
  | ChatMealRecordParseHistoryResponseDto
  | ChatInquiryResponseDto;

interface ChatResponseBaseDto {
  chat_category: "recommendation" | "feedback" | "general" | "meal_record_parse" | "inquiry";
  intro_message?: string;
  image_url?: string | null;
}

export interface ChatRecommendationResponseDto extends ChatResponseBaseDto {
  chat_category: "recommendation";
  recommendations?: ChatRecommendItemResponseDto[];
}

export interface ChatFeedbackResponseDto extends ChatResponseBaseDto {
  chat_category: "feedback";
  feedback?: FeedbackItemDto;
  recognized_foods?: ChatFoodImageRecognizedMenuResponseDto[];
  recognized_nutrition?: NutritionLabelRecognitionResponseDto;
}

export interface ChatGeneralResponseDto extends ChatResponseBaseDto {
  chat_category: "general";
  general_answer?: string;
}

/** 채팅 기록에만 저장되는 식사 기록 후보 응답(`/chat/meal-record/parse`가 기록에 남긴다) */
export interface ChatMealRecordParseHistoryResponseDto extends ChatResponseBaseDto {
  chat_category: "meal_record_parse";
  meal_record_parse: {
    menu_ids: number[];
    menu_names: string[];
    menu_quantities: number[];
    date?: string;
    time?: number;
  };
}

export interface ChatNutritionLabelFeedbackResponseDto extends ChatResponseBaseDto {
  chat_category: "feedback";
  image_summary: string;
  menu_id?: number;
  registered_menu?: ChatNutritionLabelRegisteredMenuDto | null;
  recognized_nutrition: NutritionLabelRecognitionResponseDto;
  feedback?: never;
  recognized_foods?: never;
}

// TODO 없애야할 interface
export interface ChatNutritionLabelMenuRegisteredResponseDto extends ChatResponseBaseDto {
  chat_category: "feedback";
  action: "nutrition_label_menu_registered";
  brand?: string | null;
  menu_id: number;
  menu_name: string;
  registered_menu?: ChatNutritionLabelRegisteredMenuDto | null;
  recognized_nutrition: NutritionLabelRecognitionResponseDto;
  feedback?: never;
  recognized_foods?: never;
}

export interface ChatInquiryResponseDto extends ChatResponseBaseDto {
  chat_category: "inquiry";
}

export interface ChatNutritionLabelRegisteredMenuDto {
  brand?: string | null;
  menu_id: number;
  menu_name: string;
  registered_nutrition: NutritionLabelRecognitionResponseDto;
}

/** `/chat/history`. response_payload만 웹 union으로 좁힌다 */
export interface ChatHistoryResponseDto {
  chat_list: ChatHistoryItemResponseDto[];
}

export type ChatHistoryItemResponseDto = Omit<
  Schema<"ChatHistoryItemResponseDto">,
  "response_payload"
> & {
  response_payload: ChatRecommendResponseDto;
};
