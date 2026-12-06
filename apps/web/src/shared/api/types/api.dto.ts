// 웹 화면이 쓰는 메뉴·식사 도메인 타입과 상수.
// 응답 DTO는 api.response.dto.ts(생성 타입 별칭)에 있다. 여기 있던 응답 DTO 중복 정의는 #27에서 지웠다.
import type { MenuSimpleResponseDto as ApiMenuSimpleResponseDto } from "@/shared/api/types/api.response.dto";

export const MENU_DATA_SOURCE = {
  PUBLIC: 0,
  PERSONAL: 1,
} as const;

export const MENU_UNIT = {
  GRAM: 0,
  MILLILITER: 1,
} as const;

export const MENU_INPUT_MODE = {
  UNIT: 0,
  WEIGHT: 1,
} as const;

export const MEAL_TIME = {
  BREAKFAST: 0,
  LUNCH: 1,
  DINNER: 2,
  SNACK: 3,
  LATE_NIGHT_SNACK: 4,
} as const;

export type MenuId = number;
export type MenuDataSource = (typeof MENU_DATA_SOURCE)[keyof typeof MENU_DATA_SOURCE];
export type MenuUnit = (typeof MENU_UNIT)[keyof typeof MENU_UNIT];
export type MealMenuInputMode = (typeof MENU_INPUT_MODE)[keyof typeof MENU_INPUT_MODE];
export type MealTime = (typeof MEAL_TIME)[keyof typeof MEAL_TIME];
export type ApiDate = string;

export interface MenuIdField {
  id: MenuId;
}

export interface SearchInputField {
  input: string;
}

export interface MenuBaseFields extends MenuIdField {
  data_source: MenuDataSource;
  is_deleted: number;
  name: string;
  brand: string;
  category: string;
  unit: MenuUnit;
  weight: number;
  unit_quantity: string;
  calories: number;
  carbs: number;
  protein: number;
  fat: number;
}

export interface MenuNutrientFields {
  carbs: number;
  sugars: number;
  sugar_alchol: number;
  dietary_fiber: number;
  protein: number;
  fat: number;
  sat_fat: number;
  trans_fat: number;
  un_sat_fat: number;
  sodium: number;
  caffeine: number;
  potassium: number;
  cholesterol: number;
  alcohol: number;
}

export const MENU_NUTRIENT_FIELD_KEYS = [
  "carbs",
  "sugars",
  "sugar_alchol",
  "dietary_fiber",
  "protein",
  "fat",
  "sat_fat",
  "trans_fat",
  "un_sat_fat",
  "sodium",
  "caffeine",
  "potassium",
  "cholesterol",
  "alcohol",
] as const satisfies ReadonlyArray<keyof MenuNutrientFields>;

export type MenuNutrientFieldKey = (typeof MENU_NUTRIENT_FIELD_KEYS)[number];

type MenuSimpleSubNutrientFields = Partial<
  Pick<MenuNutrientFields, "sugars" | "sat_fat" | "trans_fat" | "un_sat_fat">
>;

export interface SearchMenuRequestDto extends SearchInputField {
  limit: number;
  cursor?: number | null;
}

export type RegisterMenuRequestDto = Pick<
  MenuBaseFields,
  "name" | "brand" | "unit" | "weight" | "calories"
> &
  MenuNutrientFields;

export const MEAL_TYPE_OPTIONS = [
  { key: "0", label: "아침" },
  { key: "1", label: "점심" },
  { key: "2", label: "저녁" },
  { key: "3", label: "간식" },
  { key: "4", label: "야식" },
] as const;

export type MealType = (typeof MEAL_TYPE_OPTIONS)[number]["key"];
export type MealServingInputMode = "unit" | "weight";

type NullableMenuNutrientFields = {
  [K in keyof MenuNutrientFields]?: MenuNutrientFields[K] | null;
};

export type MealMenuItem = Omit<
  ApiMenuSimpleResponseDto,
  "brand" | "category" | "unit" | "weight" | keyof MenuSimpleSubNutrientFields
> &
  Partial<Pick<ApiMenuSimpleResponseDto, "brand" | "category" | "unit">> & {
    is_deleted?: number;
    weight?: MenuBaseFields["weight"] | null;
  } & NullableMenuNutrientFields & {
    serving_input_mode?: MealServingInputMode;
    serving_input_value?: number;
  };

export type MealPhotoGroup = {
  id: string;
  imageSrc: string;
  imageAlt: string;
  items: MealMenuItem[];
};

export const MEAL_TYPE_SET: ReadonlySet<MealType> = new Set(
  MEAL_TYPE_OPTIONS.map((option) => option.key),
);

export type NutrientServingUnit = "g" | "ml";

// Profile
export type TargetRatio = [carb: number, protein: number, fat: number];

export type amount_preference_level = "light" | "regular" | "hearty";
