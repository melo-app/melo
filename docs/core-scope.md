# 핵심 범위

틀리면 결과 전체가 틀리는 좁은 영역은 더 엄격한 PR 기준으로 다룬다. 이 문서는 그 범위를 파일·함수 단위로 정하고, 이 범위의 PR 기준과 나머지 영역의 확인 방식을 정한다. 나머지 영역은 기계 검사와 동작 확인에 맡긴다.

경로는 이동 후 기준(`apps/backend/…`)이다. 백엔드 이동 이슈가 머지되기 전에는 `3hyeonS/menu-ranker`의 같은 경로(`apps/backend/` 뺀 것)를 본다. 리팩토링으로 이름이 바뀌면 같은 PR에서 이 표를 고친다.

## 1. 핵심 범위

| 영역 | 파일 | 함수 | 하는 일 |
|---|---|---|---|
| 섭취 영양 계산 | `apps/backend/src/utils/recorded-nutrition.util.ts` | `getRecordedWeightMultiplier` | 기록량(`meal_menu.quantity`, g/ml) ÷ 메뉴 기준량(`menu.weight`) 배수. weight 0이면 0 |
| 기본 칼로리·탄단지 | `apps/backend/src/utils/bmr.util.ts` | `calculateMifflinStJeorBmr` | 성별·나이·키·몸무게 → BMR. auth·home·chat이 같이 쓴다 |
| 식단 점수 피드백 | `apps/backend/src/chat/meal-feedback-score.util.ts` | `buildMealFeedbackScoreContext`, `getMealFeedbackCalorieScore`, `buildMealFeedbackMacroScoreItem` | 목표 대비 칼로리 차이율·탄단지 비율 → 점수 항목. 순수 함수이고, 기록 조회·끼니별 합계는 `ChatService.mealFeedback`이 해서 넘긴다(#66) |
| 식당 메뉴 추천 순위 | `apps/backend/src/restaurant/restaurant-recommendation-ranking.util.ts` | `fallbackRankings`, `assignRecommendations` (+ `apps/backend/src/chat/chat-restaurant-menu-ranker.ts`의 `ChatRestaurantMenuRanker.rankRestaurantMenusByFilter`) | 저칼로리·단백질·균형 세 필터 순위, Gemini 실패 시 규칙 기반. 규칙 순위·필터 간 배정은 순수 함수이고, Gemini 세 필터 순위는 `ChatRestaurantMenuRanker`, Gemini 호출 결과 합치기·캐시는 `RestaurantService`가 한다(#68) |

## 2. 핵심 범위의 PR 기준

- **한 PR에 한 영역.** 위 표의 한 줄(또는 붙어 있는 두 줄)만 다룬다. 다른 영역 변경이 필요하면 PR을 나눈다.
- **작게.** 테스트를 뺀 변경을 대략 200줄 이내로 둔다. 넘으면 나눌 수 있는지 먼저 본다.
- **순수 함수로 분리.** 계산·쿼리 조립은 DB·HTTP·모델 없이 입력 → 출력으로 테스트한다. DB·외부 호출은 바깥에서 감싼다.
- **손으로 계산한 값으로 테스트.** 지표·점수는 사람이 계산한 예시를 기대값으로 쓴다. 경계 사례(0개, 같은 점수, 결과 부족, 빈 입력)를 넣는다.
- **PR 본문**: 파일별 동작을 입력 → 출력 예시로 설명한다.
- **머지 기준**: 다른 PR과 같다(CI 통과, PR 본문의 동작 변경 여부 근거). 사용자 설명 확인은 받지 않는다(#66 결정).

## 3. 나머지 영역의 확인 방식

나머지 영역은 한 줄씩 읽기보다 **동작 확인** 위주로 본다. 기계로 검사할 수 있는 것은 테스트·CI로 확인한다.

| 영역 | 확인 방식 |
|---|---|
| API 핸들러·오류 응답 | 계약 스냅샷 테스트(`apps/backend/src/contract/`), 생성 타입 최신 여부(`make generate-check`), 웹·앱 타입 검사 |
| 설정 | `.env.example`과 설정 코드 일치 테스트 |
| 외부 데이터 가져오기 | 받은 데이터 형식의 고정 샘플로 변환 결과를 비교하는 테스트 |
| 외부 의존 장애 대체 | 가짜 구현에 오류·지연을 주입하는 테스트, 배포 환경 시연 |
| 화면(웹·앱) | 시뮬레이터·브라우저에서 직접 써 보며 확인. API 타입은 `packages/api-types`에서 생성 |
| 배포 | 배포 환경 시연과 로그 확인 |

이 영역에서도 동작이 이상하면 원인을 이해할 때까지 읽는다. 핵심 범위로 옮겨야 할 코드가 보이면 이 문서를 고친다.

## 4. X를 바꾸면 Y도

폴더별 목록은 각 폴더의 `CLAUDE.md`가 기준이다. 위 표의 파일·함수 이름이 구현에서 정해지거나 바뀌면 이 문서의 표를 같은 PR에서 고친다.

## 확인 필요

- [x] 위 표의 범위를 사용자와 확정(합치기 후 리팩토링 계획 전에) → 표 4줄로 확정(#8 결정, 2026-12-07)
- [x] 음식 사진 메뉴 매칭(`FoodImageMenuMatcher`)을 핵심 범위에 넣을지 → 넣지 않는다. 결과가 사진 피드백에서만 쓰이고 사용자가 메뉴를 고칠 수 있어 동작 확인·기계 검사 위주로 본다(#8 결정, 2026-12-07)
