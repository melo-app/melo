import {
  RestaurantRankingMenu,
  assignRecommendations,
  fallbackRankings,
} from './restaurant-recommendation-ranking.util';

// 식당 메뉴 추천의 규칙 기반 순위(Gemini 실패·순위 부족 때 쓰는 대체 순위)와 필터 간 메뉴 배정(#68).
// 기대값은 사람이 손으로 계산한 값이고, 계산 과정을 각 테스트 주석에 적었다.
// 같은 테스트를 옮기기 전 코드(main c93c424의 RestaurantService private 메서드)에도 돌려 같은 결과를 확인했다(PR 본문 참고).
//
// 규칙 요약
// - 저칼로리: 칼로리 오름차순
// - 단백질: 단백질 내림차순, 같으면 칼로리 오름차순
// - 균형: 탄단지 칼로리 비율(탄 4kcal/g, 단 4kcal/g, 지 9kcal/g)이 50:20:30에서 떨어진 거리 오름차순, 같으면 칼로리 오름차순
//   거리 = |탄 비율 - 0.5| + |단 비율 - 0.2| + |지 비율 - 0.3|. 탄단지가 모두 없으면(합 0) 가장 뒤.
// - 값이 null·숫자가 아닌 문자열이면 0으로 본다. DB decimal 문자열('500')은 숫자로 바꾼다.
// - 모든 기준이 같으면 입력 순서를 지킨다(Array.prototype.sort는 안정 정렬).

// DB decimal 컬럼은 실행 중 문자열로 올 수 있어 영양값에 string·null도 받는다.
// 필드 이름은 RestaurantRankingMenu에서 가져오므로 util 입력 타입의 필드가 바뀌면 이 spec이 컴파일되지 않는다.
type NutritionValue = number | string | null;
type Menu = { [K in keyof RestaurantRankingMenu]: NutritionValue };

function menu(
  id: number,
  calories: NutritionValue,
  carbs: NutritionValue,
  protein: NutritionValue,
  fat: NutritionValue,
): RestaurantRankingMenu {
  const value: Menu = { id, calories, carbs, protein, fat };
  return value as RestaurantRankingMenu;
}

// 기본 메뉴 4개. 탄단지 칼로리와 균형 거리:
// 1: 500kcal, 탄 50g·단 30g·지 20g → 200·120·180 (합 500) → 비율 0.4·0.24·0.36
//    거리 = 0.1 + 0.04 + 0.06 = 0.2
// 2: 600kcal, 탄 75g·단 30g·지 20g → 300·120·180 (합 600) → 비율 0.5·0.2·0.3 → 거리 0
// 3: 200kcal, 탄 10g·단 40g·지 0g → 40·160·0 (합 200) → 비율 0.2·0.8·0
//    거리 = 0.3 + 0.6 + 0.3 = 1.2
// 4: 350kcal, 탄단지 모두 null → 합 0 → 가장 뒤(Number.MAX_SAFE_INTEGER)
const baseMenus = [
  menu(1, 500, 50, 30, 20),
  menu(2, 600, 75, 30, 20),
  menu(3, 200, 10, 40, 0),
  menu(4, 350, null, null, null),
];

describe('fallbackRankings', () => {
  it('ranks the three filters by the hand-computed rules', () => {
    // 저칼로리: 200(3) < 350(4) < 500(1) < 600(2)
    // 단백질: 40(3) > 30(1) = 30(2) > 0(4, null). 1·2는 단백질이 같아 칼로리 500 < 600으로 1이 앞
    // 균형: 거리 0(2) < 0.2(1) < 1.2(3) < 탄단지 없음(4)
    expect(fallbackRankings(baseMenus)).toEqual({
      저칼로리: [3, 4, 1, 2],
      단백질: [3, 1, 2, 4],
      균형: [2, 1, 3, 4],
    });
  });

  it('returns empty rankings when there is no candidate', () => {
    expect(fallbackRankings([])).toEqual({
      저칼로리: [],
      단백질: [],
      균형: [],
    });
  });

  it('keeps the input order when every criterion ties', () => {
    // 10·11은 칼로리 400, 단백질 20, 탄단지(탄 40g·단 20g·지 16g → 160·80·144, 합 384)가 모두 같다.
    // 12는 300kcal로 저칼로리 1위, 단백질 10g으로 단백질 꼴찌.
    // 12의 균형: 탄 30g·단 10g·지 10g → 120·40·90 (합 250) → 비율 0.48·0.16·0.36
    //   거리 = 0.02 + 0.04 + 0.06 = 0.12
    // 10·11의 균형: 비율 160/384 = 0.41667·80/384 = 0.20833·144/384 = 0.375
    //   거리 = 0.08333 + 0.00833 + 0.075 = 0.16667 > 0.12 → 12가 앞
    // 10·11은 모든 기준이 같아 입력 순서(11, 10)를 지킨다.
    const menus = [
      menu(11, 400, 40, 20, 16),
      menu(10, 400, 40, 20, 16),
      menu(12, 300, 30, 10, 10),
    ];

    expect(fallbackRankings(menus)).toEqual({
      저칼로리: [12, 11, 10],
      단백질: [11, 10, 12],
      균형: [12, 11, 10],
    });
  });

  it('breaks a balance-distance tie by calories', () => {
    // 20: 650kcal, 탄 75g·단 30g·지 20g → 300·120·180 → 비율 0.5·0.2·0.3 → 거리 0
    // 21: 300kcal, 탄 37.5g·단 15g·지 10g → 150·60·90 → 비율 0.5·0.2·0.3 → 거리 0
    // 거리가 같아 칼로리 300(21) < 650(20)으로 21이 앞
    const menus = [menu(20, 650, 75, 30, 20), menu(21, 300, 37.5, 15, 10)];

    expect(fallbackRankings(menus).균형).toEqual([21, 20]);
  });

  it('reads decimal strings as numbers and missing values as zero', () => {
    // 30: 칼로리 '450.5'(문자열) → 450.5, 단백질 '25' → 25
    // 31: 칼로리 null → 0이라 저칼로리 1위가 된다(현재 동작), 단백질 'abc' → 0
    // 32: 칼로리 300, 단백질 null → 0
    // 저칼로리: 0(31) < 300(32) < 450.5(30)
    // 단백질: 25(30) > 0(31) = 0(32). 31·32는 칼로리 0 < 300으로 31이 앞
    const menus = [
      menu(30, '450.5', null, '25', null),
      menu(31, null, null, 'abc', null),
      menu(32, 300, null, null, null),
    ];

    const rankings = fallbackRankings(menus);

    expect(rankings.저칼로리).toEqual([31, 32, 30]);
    expect(rankings.단백질).toEqual([30, 31, 32]);
  });
});

describe('assignRecommendations', () => {
  // 배정 순서는 저칼로리 > 단백질 > 균형이다.
  // 필터마다: 앞 필터가 가져가지 않은 메뉴를 순위대로 limit개 고르고, 모자라면 순위 앞에서부터 앞 필터가 가져간 메뉴로 채운다.
  // 결과는 그 필터의 순위 순서로 둔다.

  it('keeps an overlapping menu in the earlier filter and fills short filters with duplicates', () => {
    // limit 2
    // 저칼로리 [1,2,3,4,5]: 아직 가져간 메뉴가 없어 1·2 → [1, 2]. 가져간 메뉴 {1,2}
    // 단백질 [2,1,6,3]: 2·1은 이미 가져갔으므로 남은 6·3 → 순위 순서 [6, 3]. 가져간 메뉴 {1,2,3,6}
    // 균형 [1,6,7,2]: 남은 메뉴는 7뿐 → 1개 모자라 순위 맨 앞 1로 채움 → 순위 순서 [1, 7]
    expect(
      assignRecommendations(
        {
          저칼로리: [1, 2, 3, 4, 5],
          단백질: [2, 1, 6, 3],
          균형: [1, 6, 7, 2],
        },
        2,
      ),
    ).toEqual({ 저칼로리: [1, 2], 단백질: [6, 3], 균형: [1, 7] });
  });

  it('gives the same top menu only to the first filter when three filters share it', () => {
    // limit 1, 세 필터 순위가 모두 [5,6,7]
    // 저칼로리: 5. 단백질: 5는 가져갔으므로 6. 균형: 5·6을 가져갔으므로 7
    expect(
      assignRecommendations(
        { 저칼로리: [5, 6, 7], 단백질: [5, 6, 7], 균형: [5, 6, 7] },
        1,
      ),
    ).toEqual({ 저칼로리: [5], 단백질: [6], 균형: [7] });
  });

  it('returns every menu in each filter when there are fewer menus than the limit', () => {
    // limit 5, 메뉴 3개. 저칼로리가 1·2·3을 모두 가져가고,
    // 단백질·균형은 남은 메뉴가 없어 자기 순위의 1·2·3으로 채운다(5개가 되지 않음).
    expect(
      assignRecommendations(
        { 저칼로리: [1, 2, 3], 단백질: [3, 2, 1], 균형: [2, 3, 1] },
        5,
      ),
    ).toEqual({ 저칼로리: [1, 2, 3], 단백질: [3, 2, 1], 균형: [2, 3, 1] });
  });

  it('returns empty lists when there is no candidate', () => {
    expect(
      assignRecommendations({ 저칼로리: [], 단백질: [], 균형: [] }, 5),
    ).toEqual({ 저칼로리: [], 단백질: [], 균형: [] });
  });

  it('assigns the hand-computed fallback rankings (Gemini failure path)', () => {
    // RestaurantService는 Gemini가 실패하면 assignRecommendations(fallbackRankings(후보), limit)를 쓴다.
    // 기본 메뉴 4개의 대체 순위(위 첫 테스트): 저칼로리 [3,4,1,2], 단백질 [3,1,2,4], 균형 [2,1,3,4]
    // limit 2
    // 저칼로리: 3·4 → [3, 4]. 가져간 메뉴 {3,4}
    // 단백질: 3·4를 빼면 1·2 → [1, 2]. 가져간 메뉴 {1,2,3,4}
    // 균형: 남은 메뉴가 없어 순위 앞 2·1로 채움 → [2, 1]
    expect(assignRecommendations(fallbackRankings(baseMenus), 2)).toEqual({
      저칼로리: [3, 4],
      단백질: [1, 2],
      균형: [2, 1],
    });
  });
});
