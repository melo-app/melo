# 식당 메뉴 분류·AI 태그 (`restaurant_menu_classification`)

식당 BEST 5를 Gemini 순위 호출에서 계산으로 바꾸려고(3hyeonS/menu-ranker#53), **메뉴마다 AI로 한 번** 메뉴 분류와 AI 태그를 매겨 저장한다(3hyeonS/menu-ranker#52).
기준은 백엔드 제안서(2026-11-29 확정) 2·3·9장과 이슈 3hyeonS/menu-ranker#52의 `## 결정` 댓글이다. 영양 추정(3hyeonS/menu-ranker#41, `docs/kakao-menu-nutrition-estimate.md`)과는 **별도 호출**이고, 태그는 영양성분 숫자를 보지 않는다.

## 흐름

1. `restaurant:menu-class:classify`: 개인 식당 메뉴(카카오 지역 폴더)와 브랜드 메뉴(CSV 또는 DB)를 키 단위로 모아, 20개 묶음으로 Gemini에 보낸다. 결과는 JSONL. DB에는 쓰지 않는다.
2. `restaurant:menu-class:evaluate`: 제안서 9장 예시 메뉴가 기대 점수와 맞는지, 매장 수 상위 실제 메뉴가 어떻게 매겨지는지 본다(시범 평가).
3. `restaurant:menu-class:import`: JSONL을 테이블에 upsert한다(`--validate-only`로 계획만 볼 수 있음).
4. 순위 계산(3hyeonS/menu-ranker#53)이 같은 키 함수로 메뉴 → 분류·태그를 찾는다. **이 PR에서는 API가 이 테이블을 읽지 않는다.**

## 키 (`src/utils/menu-classification-key.util.ts`)

| 대상 | 키 구성 | 이유 |
|---|---|---|
| 개인 식당(카카오 지점 메뉴) | 3hyeonS/menu-ranker#41 정규화 메뉴명 + 양 표기 등급 + 식당 쪽 | 3hyeonS/menu-ranker#41 정규화는 `(대)`·`L`·`2인분`을 지운다. 그대로 쓰면 `보쌈(2인분)`이 `보쌈`과 같은 결과를 받아 다인분 분류와 "양이 이름에 드러나면 가벼움에 반영"을 못 지킨다(3hyeonS/menu-ranker#52 결정 1) |
| 브랜드(`restaurant_menu`) | `restaurant.normalized_name` + 메뉴명 원문 + 메뉴 카테고리 | `restaurant:import`가 `restaurant_menu.id`를 바꿔도 이어진다. `source_key`는 영양값까지 해시해서 값이 바뀌면 끊긴다 |

- 키는 `menu_key`(sha256 hex) 한 컬럼이다. 사람이 읽는 값(`menu_name`·`portion`·`restaurant_side`·`brand_key`·`brand_menu_category`)은 따로 저장한다. 적재할 때 이 값으로 키를 다시 계산해 맞지 않는 줄은 버린다.
- **양 표기 등급**(`menuPortionOf`): `multi`(2인 이상·2인세트·2~3인·패밀리·파티) > `large`(단독 대·특·특대·대자·大·L·XL, 라지·점보·곱빼기·곱배기·대용량) > `regular`. 소·중·S·M·R·1인분·`1~2인`·`1.5L`(용량)·`L.A갈비`는 보통이다. 3hyeonS/menu-ranker#41 정규화가 괄호 안 표기를 지우므로, 새 크기 표기를 발견하면 여기에 더해야 키가 나뉜다(바꾸면 재분류·재적재).
- **식당 쪽**(제안서 3장): 카카오 `카페 > …`, `간식 > 제과,베이커리 · 떡,한과 · 아이스크림 · 도넛 · 초콜릿`, `식품판매 > 아이스크림판매`와 브랜드 카테고리 `카페`·`베이커리`는 `cafe`, 나머지는 `meal`. 지금 수집분에는 카페 쪽 개인 식당이 없지만(3hyeonS/menu-ranker#51 보류), 추가 수집분이 들어오면 같은 이름도 쪽별로 따로 매긴다(3hyeonS/menu-ranker#52 결정 2).
- 프롬프트에는 그 키에서 가장 많이 쓰인 원문 메뉴명과 가장 많은 카카오 카테고리('음식점 > ' 뗀 값)를 넣는다. 세부 카테고리를 키에 넣으면 키가 52% 늘어 넣지 않았다.
- **규칙을 바꾸면 이미 적재한 값과 메뉴의 연결이 달라진다.** 바꿀 때는 분류를 다시 돌리고 적재한다. 3hyeonS/menu-ranker#41 정규화(`branch-menu-name.util`)를 바꿔도 마찬가지다.

## 매기는 값

| 값 | 내용 |
|---|---|
| `menu_class` | `meal`(식사, 술집 안주 포함) · `drink`(음료) · `alcohol`(주류) · `dessert`(디저트) · `bread`(빵) · `side`(사이드) · `option`(옵션: 샷·토핑·사리·곱빼기 추가·사이즈업) · `sauce`(소스·드레싱) · `multi_serving`(다인분) · `kids`(키즈) · `set`(세트) · `non_food`(비음식: 용기·일회용품·쿠폰·콜키지·배달팁) |
| `menu_type` | 메뉴 종류 라벨. 짧은 자유 텍스트(포케·비빔밥·아메리카노 등, 3hyeonS/menu-ranker#52 결정 3). 앱 노출은 별도 결정 |
| `protein_score`·`balance_score`·`lightness_score` | 단백질 중심·구성 균형·가벼움 1~5(제안서 9장 점수표를 프롬프트에 그대로 넣음) |
| `tag_basis` | `explicit`(이름·설명에 재료) / `typical`(그 종류의 흔한 구성으로 추정) / `unknown`(종류도 모름) |
| `low_confidence` | '확신 낮음' = `tag_basis`가 `typical`·`unknown`. 순위 동점이면 뒤로(제안서 8장) |
| `tag_rule` | AI 대신 규칙으로 정한 태그: `cafe_drink`, `unknown_type` |
| `status` | `ok` / `failed`(재시도 후에도 응답 없음 → 태그 없음, 순위에서 맨 뒤) |

규칙(응답을 받은 뒤 코드가 적용, `finalizeClassification`):

- 비음식: 태그를 매기지 않는다(NULL). 영양 추정값이 있어도 쓰지 않는 것은 3hyeonS/menu-ranker#53이 이 분류를 보고 처리한다.
- `unknown`: 세 태그를 3으로 둔다.
- 카페 쪽 식당의 음료: 단백질 중심·구성 균형을 1로 고정한다(프로틴 음료 포함). 가벼움은 AI 값이다.
- 프롬프트에도 같은 규칙을 적지만, 저장 값은 코드 규칙이 정한다.

입력은 메뉴 이름·설명·메뉴 분류 맥락(브랜드 메뉴 카테고리)·식당 카테고리·카페 여부뿐이다. 장소 id·주소·사용자 정보·영양성분은 넣지 않는다(`docs/restaurant-nutrition-prompt-data-boundary.md`와 같은 경계). **메뉴 설명은 지금 수집 데이터(카카오·브랜드)에 없어 비어 있다.**

## 테이블

마이그레이션: `src/migrations/1784100000000-AddRestaurantMenuClassification.ts`(새 테이블만 만든다). 엔티티: `src/restaurant/entity/restaurant-menu-classification.entity.ts`.
위 값 외에 `sample_name`·`restaurant_category`(프롬프트에 넣은 값), `model`·`prompt_version`(`restaurant-menu-class-v1`), `input_tokens`·`output_tokens`(묶음 토큰 ÷ 메뉴 수), `error`, `classified_at`이 있다.

## 호출·실패 처리 (`scripts/kakao-map/menu-classifier.ts`)

1. 20개 묶음(`--batch-size`), temperature 0, JSON 응답. 모델은 `--model` 하나로 고정한다(env의 fallback 모델 없음).
2. 분류가 없거나 태그가 빠진·범위 밖 항목만 모아 한 번 더 묻는다. 그래도 틀리면 `status: failed`(분류만 받았으면 분류는 남김).
3. 호출 실패(5xx·타임아웃·JSON 아님)는 지수 백오프(2초 × 2^n, 지터 0.5~1.5배)로 `--max-retries`번 다시 보낸다. 그래도 실패하면 그 묶음은 `failed`.
4. **HTTP 429·402(그리고 401·403, API 키 오류(`API_KEY_INVALID`)·결제 미설정(`FAILED_PRECONDITION`)인 400)는 재시도하지 않고 즉시 멈춘다.** 그 밖의 400은 일반 실패로 재시도한다. 새 묶음을 시작하지 않고, 멈춘 묶음의 메뉴는 결과를 쓰지 않는다. CLI는 종료 코드 2로 끝난다. 3hyeonS/menu-ranker#41에서 402(선불 크레딧 소진)와 429(월 지출 한도)를 재시도하며 실패를 쌓았던 일을 막는다. `HttpGeminiClient`는 원래 오류를 `ServiceUnavailableException`으로 바꿔 던지므로 상태 코드는 `onAttemptError`로 받는다.
5. 재시작: 결과 파일에 `status: ok`로 있는 키는 건너뛴다. 멈추거나 끊기면 같은 명령을 다시 실행한다. `failed`인 키만 다시 시도한다.
6. 추가 수집분: 같은 명령에 새 지역 폴더를 넣어 다시 돌리면 새 키만 매긴다(이미 있는 키는 건너뜀).

## 실행

입력은 메인 체크아웃의 지역 폴더(`kakao-map/<시·도>/<구·시·군>/`, `restaurant:branch-import`와 같은 4개 파일)와 브랜드 메뉴다. 개인 식당을 가르는 장소 선택은 `restaurant:branch-import`와 같다(`planBranchImport`). 브랜드 지점 판정에는 운영 브랜드 이름(`--brands-file=kakao-map/prod-brand-names.txt`)을 쓴다.

```bash
# 지역 폴더만 넘긴다(trial*/는 넣지 않는다).
# 대상 수·예상 토큰·비용(호출·DB 쓰기 없음)
$ npm run restaurant:menu-class:classify -- kakao-map/{서울,경기,인천,부산,대구,광주,대전,울산,세종}/*/ \
    --brand-menus=brand-nutrition/all-menus.csv --brands-file=kakao-map/prod-brand-names.txt --dry-run

# 시범 평가(허락 후, Gemini 호출): 예시 63개 + 실제 상위 200개
$ npm run restaurant:menu-class:evaluate -- kakao-map/{서울,경기,인천,부산,대구,광주,대전,울산,세종}/*/ \
    --brands-file=kakao-map/prod-brand-names.txt --sample=200

# 전체 분류(허락 후, Gemini 호출). 브랜드 메뉴는 운영 DB에서 읽기 전용으로 읽는다
$ npm run restaurant:menu-class:classify -- kakao-map/{서울,경기,인천,부산,대구,광주,대전,울산,세종}/*/ \
    --brand-menus=db --brands-file=kakao-map/prod-brand-names.txt

# 적재 계획(DB 쓰기 없음) → 적재(허락 후, 마이그레이션 뒤)
$ npm run restaurant:menu-class:import -- kakao-map/menu-classification/classifications.jsonl --validate-only
$ npm run restaurant:menu-class:import -- kakao-map/menu-classification/classifications.jsonl
```

| 옵션 | 기본값 | 설명 |
|---|---|---|
| `--brand-menus` | 없음 | 브랜드 메뉴 CSV 경로(23열 표준) 또는 `db`(`restaurant_menu`+`restaurant`, 읽기 전용 트랜잭션). 없으면 브랜드는 빼고 개인 식당만 |
| `--brands-file` / `--references` | — | 카카오 지점의 브랜드 판정용 브랜드명. 지역 폴더를 넘기면 둘 중 하나가 필요하다 |
| `--limit` | 전체 | 브랜드 → 개인 식당(매장 수 순) 순서의 앞에서 자른다. **누적 상한**이다(이미 끝난 키를 빼기 전에 자른다). 그래서 같은 명령을 다시 실행하면 중단된 곳부터 이어지고, 범위를 늘리려면 N을 키운다 |
| `--batch-size` | 20 | 한 요청의 메뉴 수 |
| `--concurrency` | 5(평가 3) | 동시 요청 수 |
| `--rpm` | 300 | 분당 요청 시작 수 상한 |
| `--max-retries` | 3 | 호출 실패 재시도(중지 상태 코드는 재시도하지 않음) |
| `--timeout-ms` | 60000 | 요청 타임아웃 |
| `--model` | `gemini-2.5-flash-lite` | 3hyeonS/menu-ranker#41과 같은 모델. 시범 평가 결과를 보고 바꿀 수 있다 |
| `--input-price`, `--output-price` | 0.1, 0.4 | 비용 계산용 1M 토큰당 USD(2026-10-18 Standard). 실행 전 현재 단가를 확인한다 |
| `--output` | `kakao-map/menu-classification/classifications.jsonl` | git ignore 경로만 허용 |

### dry-run 결과 (2026-11-29, 108개 지역 + 브랜드 CSV 8,803행)

| 범위 | 키 | 요청 | 입력 토큰 | 출력 토큰 | 예상 비용(Standard) | 이론 시간 |
|---|---:|---:|---:|---:|---:|---:|
| 전체 | 446,888 | 22,345 | 28.9M | 20.1M | 약 $10.9 | 약 3.7시간(동시 5) / RPM 300 기준 최소 75분 |

- 개인 식당 276,612곳·메뉴 3,294,990행 → 438,085키(3hyeonS/menu-ranker#41 정규화 이름 406,128종). 양 표기 등급 `large` 24,692 · `multi` 25,441키. 식당 쪽 `cafe` 5,402키는 모두 브랜드(카페·베이커리)다.
- 브랜드는 CSV 기준 8,803키다. 운영 `restaurant_menu`(약 6,600행)와 다를 수 있으므로 실제 실행은 `--brand-menus=db`로 한다.
- 입력 토큰은 글자 수 × 0.39(3hyeonS/menu-ranker#41 보정값), 출력은 메뉴당 45토큰으로 잡은 **추정치**다. 비용의 약 3/4이 출력이다. 시범 평가의 `tokensPerMenu`로 다시 계산한다.
- 메모리: 108개 폴더를 읽으면 로컬 RSS 약 1.6GB, 약 30초. 로컬에서 돌린다.
- 토큰·비용 기록은 성공한 응답의 `usageMetadata`만 더한다. 모든 재시도가 실패한 호출이나 JSON이 아니어서 버린 응답의 토큰은 빠지므로(`HttpGeminiClient`가 파싱 실패 때 usage를 버림), 실제 청구액은 Google AI Studio 사용량에서 확인한다.

## 평가 (`restaurant:menu-class:evaluate`)

- `cases`: 제안서 9장 점수표의 예시 메뉴와 3장 분류 예 63개(`CLASSIFICATION_EVALUATION_CASES`). 분류 정답률, 태그별 정확 일치·±1 일치 비율, 종류 모름 예시가 `unknown`으로 나오는지, 틀린 항목 목록을 낸다. 예시가 프롬프트에도 들어 있으므로 "점수표를 따르는지"를 보는 검사다.
- `samples`: 지역 폴더를 넘기면 매장 수 상위 실제 개인 식당 키 `--sample`개(기본 200)를 매겨 표로 남긴다. 정답이 없으므로 사람이 본다(특히 포케·샐러드·덮밥, 제안서 9장 '확인할 것').
- 결과: `kakao-map/menu-classification/evaluation.jsonl`, `evaluation-summary.json`(메뉴당 실제 토큰·비용 포함). 다시 실행하면 이미 ok인 항목은 건너뛴다. 예시는 배열 위치가 아니라 키·입력(이름·카테고리)으로 찾으므로 예시를 고쳐도 이전 결과와 섞이지 않는다. 프롬프트를 바꿨으면 `--output`을 새 파일로 준다.

## 적재 (`restaurant:menu-class:import`)

- 파일을 줄 단위로 읽어 1,000줄씩 넣는다(3hyeonS/menu-ranker#41 적재가 EC2 heap 256MB에서 OOM 난 것을 피함). 계획 단계는 키마다 작은 요약만 들고 있다.
- `ok` 줄은 `menu_key`로 upsert(나중 줄이 이김). `failed` 줄은 그 키가 없을 때만 넣는다(INSERT IGNORE) — 이미 있는 `ok`를 덮지 않는다.
- `--validate-only`: 줄 수·잘못된 줄·키 수·실패만 있는 키·분류별·식당 쪽별 수·확신 낮음 수를 보여 주고 끝낸다.

## 3hyeonS/menu-ranker#53에서 쓰는 법

- 개인 식당 메뉴: `kakaoMenuClassificationKey(kakaoMenuClassificationKeyParts(restaurant_branch_menu.name, restaurant_branch.kakao_category))`.
- 브랜드 메뉴: `brandMenuClassificationKey({ brandKey: restaurant.normalized_name, menuName: restaurant_menu.name, menuCategory: restaurant_menu.menu_category })`.
- 행이 없거나 `status = failed`이면 태그 없음(태그를 쓰는 단계에서 맨 뒤).

## 미결·TODO

- 분류도 받지 못한 메뉴(`menu_class` NULL)를 BEST 대상에 넣을지 — 제안서에 없음. 3hyeonS/menu-ranker#53에서 정한다.
- '단품이 따로 있는 세트'·'세트만 파는 곳' 판단은 식당 단위라 3hyeonS/menu-ranker#53이 `set` 분류를 보고 계산한다.
- `menu_type`을 앱에 보낼지(개인 식당 `menu_category`가 지금 null) — 별도 결정.
- 모델·Batch API: 기본은 3hyeonS/menu-ranker#41과 같은 `gemini-2.5-flash-lite` Standard 호출이다. Batch API(약 절반 가격)는 구현하지 않았다.
- 메뉴 설명이 생기면 `ClassificationTarget.description`에 넣는다. 키에는 들어가지 않으므로 설명이 바뀐 메뉴를 다시 매기려면 새 `--output`으로 돌린다.
