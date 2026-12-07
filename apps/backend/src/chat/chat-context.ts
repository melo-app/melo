import { ChatCategory } from './chat-intent.util';

// 채팅 답변에 넣는 대화·기록 문맥의 타입과 기본 기록 기간.
// 대화 기억(ChatConversationMemory)·사용자 기록 조회(ChatUserRecordReader)와 채팅 프롬프트 조립(chat-text-prompt.util)이 함께 쓴다(#42에서 옮김).

export const CHAT_RECORD_CONTEXT_DAYS = 3;
export const CHAT_WEIGHT_CONTEXT_DAYS = 7;
export const CHAT_STEPS_CONTEXT_DAYS = 7;

export type ChatContextSummaryItem = {
  created_at: string;
  user_input: string;
  chat_category: ChatCategory;
  intro_message: string | null;
  image_summary: string | null;
  recommended_menu_names: string[];
  feedback_menu_names: string[];
  desired_brand: string | null;
  desired_category: string | null;
  meal_time: number | null;
};

export type ChatSessionSummaryItem = {
  started_at: string;
  ended_at: string;
  summary: string;
};

export type RecentMealRecordContextItem = {
  date: string;
  meal_time: number;
  meal_time_label: string;
  menus: Array<{
    name: string;
    quantity: number;
    quantity_unit: string;
    input_mode: number;
    input_mode_label: string;
    consumed_nutrition: RecentMealNutritionContext;
  }>;
  nutrition_totals: RecentMealNutritionContext;
};

export type RecentMealNutritionContext = {
  calories: number;
  carbs: number;
  protein: number;
  fat: number;
  sugars: number;
  dietary_fiber: number;
  sodium: number;
};

export type RecentWorkoutRecordContextItem = {
  date: string;
  workout_name: string;
  workout_type: string;
  duration_minutes: number;
  burned_calories: number;
  intensity: number | null;
  sets: Array<{
    order: number;
    weight: number;
    reps: number;
  }>;
};

export type RecentWeightRecordContextItem = {
  date: string;
  weight_kg: number;
};

export type RecentStepRecordContextItem = {
  date: string;
  steps: number;
};

export type RecentWaterIntakeContextItem = {
  date: string;
  amount_ml: number;
};

export type ChatRecordContextDays = {
  meals: number;
  workouts: number;
  weights: number;
  steps: number;
  water: number;
};
