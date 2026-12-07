import { RestaurantMenuFilter } from './dto/request-dto/restaurant-detail-request-dto';
import type { RestaurantMenuEntity } from './entity/restaurant-menu.entity';
import type { RestaurantMenuRankings } from '../chat/chat-restaurant-menu-ranker';

// 식당 메뉴 추천의 규칙 기반 순위와 필터 간 메뉴 배정(핵심 범위 "식당 메뉴 추천 순위", docs/core-scope.md).
// #68에서 RestaurantService private 메서드를 본문 그대로 옮긴 순수 함수다(DB·Gemini 없이 입력 → 출력).
// RestaurantService는 Gemini 순위의 뒤를 채우거나 Gemini가 실패했을 때 fallbackRankings를 쓰고,
// 어느 경우든 마지막에 assignRecommendations로 필터별 메뉴를 고른다.
// 규칙을 바꾸면 손계산 테스트(restaurant-recommendation-ranking.util.spec.ts)의 기대값을 다시 계산한다.

// 같은 메뉴가 여러 필터에 걸리면 앞선 필터에 남긴다(3hyeonS/menu-ranker#34 결정).
export const RESTAURANT_FILTER_PRIORITY = [
  RestaurantMenuFilter.LOW_CALORIE,
  RestaurantMenuFilter.PROTEIN,
  RestaurantMenuFilter.BALANCED,
] as const;

export type FilterRecommendations = Record<RestaurantMenuFilter, number[]>;

// 규칙 기반 순위에 쓰는 메뉴 필드. RestaurantService의 DetailMenu(브랜드·개인 식당 메뉴)를 그대로 넘긴다.
export type RestaurantRankingMenu = Pick<
  RestaurantMenuEntity,
  'id' | 'calories' | 'carbs' | 'protein' | 'fat'
>;

// 우선순위가 높은 필터부터 메뉴를 차지한다. 겹치지 않는 메뉴로 limit을 못 채우면
// 그 필터 순위에서 다른 필터가 가져간 메뉴로 채우고, 결과는 그 필터의 순위 순서로 둔다.
export function assignRecommendations(
  rankings: RestaurantMenuRankings,
  limit: number,
): FilterRecommendations {
  const assignedIds = new Set<number>();
  const recommendations = {} as FilterRecommendations;

  for (const filter of RESTAURANT_FILTER_PRIORITY) {
    const ranking = rankings[filter];
    const unique = ranking.filter((id) => !assignedIds.has(id));
    const picked = new Set(unique.slice(0, limit));
    for (const id of ranking) {
      if (picked.size >= limit) {
        break;
      }
      picked.add(id);
    }

    recommendations[filter] = ranking.filter((id) => picked.has(id));
    recommendations[filter].forEach((id) => assignedIds.add(id));
  }

  return recommendations;
}

export function fallbackRankings(
  menus: RestaurantRankingMenu[],
): RestaurantMenuRankings {
  return Object.fromEntries(
    RESTAURANT_FILTER_PRIORITY.map((filter) => [
      filter,
      fallbackRecommendations(menus, filter).map((menu) => menu.id),
    ]),
  ) as RestaurantMenuRankings;
}

function fallbackRecommendations(
  menus: RestaurantRankingMenu[],
  filter: RestaurantMenuFilter,
): RestaurantRankingMenu[] {
  const sorted = [...menus];

  if (filter === RestaurantMenuFilter.LOW_CALORIE) {
    return sorted.sort(
      (a, b) => numberValue(a.calories) - numberValue(b.calories),
    );
  }

  if (filter === RestaurantMenuFilter.PROTEIN) {
    return sorted.sort((a, b) => {
      const proteinDifference = numberValue(b.protein) - numberValue(a.protein);
      return proteinDifference !== 0
        ? proteinDifference
        : numberValue(a.calories) - numberValue(b.calories);
    });
  }

  return sorted.sort((a, b) => {
    const aDistance = balanceDistance(a);
    const bDistance = balanceDistance(b);
    return aDistance !== bDistance
      ? aDistance - bDistance
      : numberValue(a.calories) - numberValue(b.calories);
  });
}

function balanceDistance(menu: RestaurantRankingMenu): number {
  const carbsCalories = numberValue(menu.carbs) * 4;
  const proteinCalories = numberValue(menu.protein) * 4;
  const fatCalories = numberValue(menu.fat) * 9;
  const macroCalories = carbsCalories + proteinCalories + fatCalories;
  if (macroCalories <= 0) {
    return Number.MAX_SAFE_INTEGER;
  }

  return (
    Math.abs(carbsCalories / macroCalories - 0.5) +
    Math.abs(proteinCalories / macroCalories - 0.2) +
    Math.abs(fatCalories / macroCalories - 0.3)
  );
}

// RestaurantService.numberValue와 같은 본문(서비스는 응답 변환에도 써서 그대로 둔다).
// 한쪽 변환 규칙을 바꾸면 다른 쪽도 바꾼다. 다르면 순위에 쓴 값과 응답에 보이는 값이 어긋난다.
function numberValue(value: number | string | null | undefined): number {
  const converted = Number(value);
  return Number.isFinite(converted) ? converted : 0;
}
