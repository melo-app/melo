# apps/backend

NestJS 10 백엔드. 앱(`apps/mobile`)이 직접 부르고, 웹(`apps/web`)은 앱 브리지를 거쳐 부른다. 예외로 카카오 웹 로그인(`/userAuth/kakao/web*`)과 그 뒤 화면(가입·구독 코드·추천 칼로리)은 브라우저가 직접 부른다. 프로젝트 전체 규칙(API 계약, 응답 형식, 운영 안전 규칙, 시크릿)은 루트 `CLAUDE.md`, 실행 방법은 루트 `README.md`의 "로컬 실행"·"로컬 MySQL".

## 백엔드 코드 규칙 (예외 없음)

- **타임존 처리 코드는 요청 없이 고치지 않는다.** 서버 로컬 시간과 KST(`Asia/Seoul`) 계산이 섞여 있지만 웹·앱이 지금 동작에 맞춰 보정하고 있다.
- 레거시 텍스트 추천 파이프라인(`ChatService.recommendWithLegacyPipeline`. `chat.service.ts`의 `recommend()` 첫 줄 주석을 풀면 롤백)과 그 경로의 헬퍼는 롤백용으로 지우지 않는다.
- 브랜드 메뉴·영양정보 수집, 수정, 재출력 전에는 매번 `docs/brand-nutrition-collection-rules.md`를 처음부터 끝까지 읽는다. 사용자가 수집 규칙을 바꾸면 이 문서를 고친다.
- 엔티티·스키마를 바꾸면 TypeORM 마이그레이션이나 pgvector 스키마 변경이 필요한지 알린다. 요청 없이 마이그레이션을 만들거나 실행하지 않는다.
- 상태를 바꾸는 `package.json` 스크립트: `db:migration:run`·`revert`, `restaurant:*` import·estimate·classify(`restaurant:import`는 restaurant 테이블을 비우고 다시 넣어 `restaurant_branch` 매핑을 NULL로 만든다), `vector:index-menus`, 벤치마크·부하 테스트, 크롤러. 실행 전 허락은 루트 규칙을 따른다.

## 명령

전체 검사는 `make backend-test`(jest `--runInBand`, CI와 같음)·`make backend-build`(`nest build`), 개발 서버는 `make backend-dev`(이슈별 포트), 로컬 DB는 `make db-create`·`backend-env`·`db-migrate`(로컬만, 허락 후). 아래는 make 타깃이 없어 `apps/backend`에서 직접(또는 루트에서 `-w apps/backend`) 돈다.

```sh
npm test -- --runInBand src/chat/chat.service.spec.ts   # 테스트 하나
npm test -- --runInBand src/contract                    # API 계약 스냅샷
npm run test:e2e                                         # 실제 MySQL 필요. CI에 없음
npm run db:migration:show                                # 적용 상태 확인(run/revert는 허락 후)
```

- 날짜 통합 테스트: 루트 `make backend-db-test`(`test/db/*.db-spec.ts`, jest 설정 `test/db/jest-db.json`). 실제 MySQL에 붙어 이슈 DB를 지우고 다시 만든 뒤 마이그레이션을 적용하고, 날짜의 "입력 → DB 원시 값 → API 응답"을 고정한다(#79). `make check` 밖이고 CI는 별도 job `db-test`(MySQL 8.4)다. 실제 모듈을 띄우고 Gemini·S3만 Fake로 바꾼다(`test/db/db-test-app.ts`). 타임존 코드를 고치는 PR은 이 테스트의 기대값이 바뀌는지가 곧 운영 동작 변경이다.
- `npm run lint`는 `--fix`로 파일을 고친다. 검사만은 `make backend-lint`(`--fix` 없음). lint는 `make check`(CI)에 포함되어 오류가 0건이어야 한다(#74). 규칙을 끄거나 `eslint-disable`로 덮지 않는다. 쓰지 않는 인자는 `_` 접두어, 쓰지 않는 catch 변수는 `catch {}`로 쓴다(`eslint.config.mjs`의 `no-unused-vars` 옵션 `argsIgnorePattern: '^_'`·`ignoreRestSiblings: true`, #74 결정). 설정은 ESLint 10 flat config `eslint.config.mjs`이고 루트 공용 설정은 없다(웹은 자기 `eslint.config.js`, ESLint 9. #75 결정). Prettier: 작은따옴표, trailing comma. 루트 `.vscode/settings.json`이 저장 시 eslint 자동 수정(`always`)이다.
- 배포: 루트 `.github/workflows/deploy.yml` + `deploy/`(`pack-release.sh`가 tar를 만들고 `deploy-ec2.sh`가 서버에서 돈다). 로컬 확인은 `make backend-release`(tar 만들기)·`make backend-deploy-test`(서버 스크립트 테스트). 절차는 `docs/deployment.md`.
- 운영 DB 마이그레이션: `make prod-migrate-show`·`-run`·`-revert`(`deploy/prod-migrate.sh` → ssh로 `deploy/migrate-ec2.sh`, 서버 `current` 릴리스의 `dist`로 실행). 메인 체크아웃에서만, `run`·`revert`는 사용자 승인 후. 작업자 세션은 실행하지 않는다. 테스트는 `make backend-migrate-test`. 배포 순서·되돌리기는 `docs/deployment.md` "DB 마이그레이션".

## 코드 구조

`src/app.module.ts`가 feature 모듈을 묶는다. 각 모듈은 `controller` / `service` / `dto/{request-dto,response-dto}` / `entity` 구성이다.

| 모듈 | 역할 |
|---|---|
| `src/chat` | Gemini 코칭: 대화, 개인화 관리, 30일 패턴 분석, 식단 점수 피드백, 메뉴판·음식 사진·영양성분표 이미지 분석, 자연어 식사 기록, 대화 세션 요약·장기 기억. `chat.service.ts` 한 파일이 약 2,300줄이고 단계별로 나누는 중이다(순서는 #23 분리 지도). 떼어 낸 순수 함수는 같은 폴더 `*.util.ts`(`chat-value`·`menu-text-similarity`·`food-image-geometry`·`chat-intent`·`chat-recommendation-score`·`chat-text-prompt`·`chat-korea-date`·`chat-server-clock`·`chat-meal-record-menu-name`·`meal-feedback-score`)에 있고, `ChatService`에는 기존 `this.X` 호출부를 위한 한 줄 위임 메서드가 남아 있다. 예외로 핵심 범위 식단 점수(`meal-feedback-score.util`)는 위임 없이 `mealFeedback`이 기록 합계를 읽어 바로 부른다(#66 결정). 떼어 낸 provider(`ChatGeminiCaller` Gemini 호출, `ChatUserRecordReader` 프로필·기록 조회, `ChatImageUploader` 이미지 업로드, `ChatConversationMemory` 대화 기록 저장·세션·요약·장기 기억과 그 타이머·Set 상태, `ChatMealRecorder` 자연어 식사 기록·메뉴 검색, `ChatRecommendationCandidateFinder` 추천 후보 조회·의도 필터·벡터 설정 getter, `ChatGenericMenuMatcher` 일반 메뉴 후보 생성·벡터/로컬 매칭(#39 벡터 오류 대체, #52 캐시), `ChatImageAnalyzer` 메뉴판·음식 사진·영양성분표 인식 단계와 영양성분표 메뉴 등록, `ChatManagementContextBuilder` 개인화 관리·30일 패턴·생리주기 문맥 조립, `ChatRecommendationPresenter` 추천 최종 선택(Gemini 재정렬)·추천·피드백 소개문 생성과 대체 문장·소개문 기준 정렬, `ChatMealFeedbackBuilder` 메뉴 피드백 응답 조립(Gemini 점수, 실패 시 규칙 점수)·피드백 후보 계획·선택 날짜 식사 피드백 요청 문맥, `ChatRestaurantMenuRanker` 식당 메뉴 추천 입력(사용자 문맥)·Gemini 세 필터 순위(핵심 범위. 호출자는 `RestaurantService`뿐이라 `ChatService`는 주입받지 않고 `ChatModule`이 export한다, #68). provider 사이 의존은 `ChatGenericMenuMatcher` → `ChatRecommendationCandidateFinder`, `ChatImageAnalyzer` → `ChatGenericMenuMatcher`, `ChatManagementContextBuilder` → `ChatUserRecordReader`, `ChatRecommendationPresenter` → `ChatRecommendationCandidateFinder`, `ChatMealFeedbackBuilder` → `ChatRecommendationPresenter`·`ChatGenericMenuMatcher`·`ChatUserRecordReader`·`ChatConversationMemory`, `ChatRestaurantMenuRanker` → `ChatUserRecordReader`·`ChatConversationMemory`처럼 기능 provider가 아래층을 주입받는 한 방향이다(반대로 주입하면 순환 의존이 된다))는 `ChatModule` providers에 등록하고, 위임 없이 주입한 필드로 바로 부르며 테스트도 그 필드를 가로챈다(#42 결정). 컨트롤러 진입점을 옮긴 provider는 `ChatController`가 바로 주입받아 부른다(#50 결정: 식사 기록 저장·삭제·메뉴 검색·파싱 → `ChatMealRecorder`, #60: 영양성분표 메뉴 등록 → `ChatImageAnalyzer`). 아직 `ChatService`에 남은 묶음이나 의존을 불러야 하는 조립 메서드는 `ChatService`에 남기고 단계만 provider로 옮긴다(#50 결정. #59 결정: `getCandidateMenus`·`getGeminiGeneratedGenericCandidateMenus`·`buildGenericMenuCandidateUserContext`는 타임존 함수 `resolveTargetDate`와 `mealTimeShareMap`이 필요해 남김. #60 결정: 이미지 흐름 진입 3개(`recommendFromMenuBoard`·`feedbackFromFoodImage`·`feedbackFromNutritionLabel`)와 `generateFoodImagePureIntroMessage`, 관리 진입 2개(`personalizedManagement`·`managementPatternAnalysis`)는 01·07·`callGeminiText`를 불러 남김. #61 결정: 05 추천 소개문·최종 선택은 Gemini를 부르지 않는 헬퍼까지 provider 하나로 옮기고, 호출자 01 `recommendWithPreparedContext`는 남아 provider 필드로 부름. #67 결정: 07 식단 피드백은 진입·조립 `mealFeedback`(`callGeminiText`를 부름)·`feedback`(레거시 파이프라인 전용, 03 `buildGenericMenuCandidateUserContext`를 부름)이 남고 09 `feedbackFromFoodImage`와 함께 `ChatMealFeedbackBuilder` 필드로 부름). 예외로 `ChatService`에 남는 의존(타임존 묶음 등)이 필요한 메서드는 `ChatService`에 남긴다. 다만 타임존 묶음 가운데 한 provider에서만 쓰는 함수는 본문을 바꾸지 않고 그 provider로 함께 옮기고(#48 결정: `getRecentRecordDateRange`·`formatLocalDate`·`getDateOnlyRange` → `ChatUserRecordReader`, #60: `getDateOnlyDifferenceInDays` → `ChatManagementContextBuilder`), `ChatService`와 provider가 함께 쓰는 함수는 본문을 바꾸지 않고 `*.util.ts`로 옮긴다(#49 결정: `formatKoreaDateTime` → `chat-korea-date.util`, #60: `formatKoreaDate`·`addDateOnlyDays`도 같은 파일, #67: 서버 로컬 시각을 쓰는 `resolveTargetDate`·`inferMealTimeFromClock` → `chat-server-clock.util`. 끼니별 칼로리 몫은 `chat-recommendation-score.util`의 `MEAL_TIME_SHARE_MAP`). `ChatService.callGeminiText(input, chatContext, ...)`는 날짜를 계산해 프롬프트를 조립하므로 남아 있고, `ChatGeminiCaller.callGeminiText(prompt)`는 이름이 같지만 조립된 프롬프트를 받는 전송부다(spec의 `spyOn(service, 'callGeminiText')`는 앞쪽을 가로챈다). 대화·기록 문맥 타입은 `chat-context.ts` |
| `src/home` | 메뉴 검색, 식사 기록, 폴더·세트, 개인 메뉴, 사진·영양성분표 인식, 운동·체중·걸음·물 기록, 캘린더·30일 분석, CSV import |
| `src/auth` | Kakao·Apple·관리자 로그인, JWT access/refresh, 구독 코드, 온보딩, 기본 칼로리·탄단지 계산 |
| `src/restaurant` | 프랜차이즈 식당 검색, 필터별 메뉴 추천, 카카오 장소 ID → 수집 식당·지점 메뉴, 개인 식당 `/detail`(아래 흐름) |
| `src/profile`, `src/menstrual` | 프로필 수정(수정마다 `user_goal` 스냅샷 추가), 생리 기록 |
| `src/gemini` | Gemini generateContent 공용 클라이언트. `GeminiClient`(abstract, DI 토큰) / `HttpGeminiClient` / `FakeGeminiClient` |
| `src/storage` | 파일 업로드·삭제. `FileStorage`(abstract) / `S3FileStorage` / `FakeFileStorage`, 업로드 키 util |
| `src/food-image` | 음식 사진 메뉴 매칭(home·chat 공용). `FoodImageMenuCatalog` / `FoodImageMenuMatcher` |
| `src/vector` | pgvector DataSource(지연 초기화), 임베딩, 메뉴 검색. Chat·FoodImage 모듈이 import |
| `src/utils` | 메뉴명 정규화·별칭, 카카오 지점 메뉴명 키, 메뉴 분류 키, 음식 사진 후보 점수, 요청 취소, BMR(`bmr.util`, auth·home·chat 공용), TTL 캐시 |
| `src/contract` | API 계약 스냅샷 테스트(라우트·guard·응답 메시지, 요청 DTO validation, 응답 shape·에러 형식), 실제 응답·라우트와 커밋된 Swagger 문서(`packages/api-types/openapi.json`) 대조 |
| `src/migrations` | MySQL 마이그레이션(`src/config/typeorm.datasource.ts`로 CLI 실행) |
| `src/swagger` | Swagger 문서 공통 설정(`swagger-config.ts`) |
| `scripts/` | import, 벤치마크, 부하 테스트, 운동 데이터, `vector-db/*.sql`, `generate-openapi.ts`(`make generate`가 부르는 문서 추출. DB 연결 없음) |
| `deploy/` | EC2 배포: `pack-release.sh`(tar), `deploy-ec2.sh`(서버), `test-deploy-ec2.sh` / 운영 마이그레이션: `prod-migrate.sh`(로컬), `migrate-ec2.sh`(서버), `test-migrate-ec2.sh` |

## 여러 파일을 봐야 이해되는 흐름

- **응답 형식**: 컨트롤러마다 `@UseInterceptors(ResponseTransformInterceptor)` + `@ResponseMsg('...')`로 성공 응답을, 전역 `CustomHttpExceptionFilter`가 에러 응답을 만든다. Swagger 문서는 `src/decorators/*-api-response-decorator.ts`로 붙인다.
- **인증**: `AuthGuard()`(passport 기본 전략 `jwt`)가 JWT의 `id`·`email`로 DB 사용자를 다시 읽는다. role은 토큰이 아니라 DB 값이 적용된다. `RolesGuard`는 `USER` 요구 시 `TESTER`도 통과시킨다(`docs/tester-accounts.md`).
- **요청 취소 전파**: `LoggingInterceptor`가 `x-request-id`를 붙이고, 연결이 끊기면 `AsyncLocalStorage` 기반 `AbortSignal`(`utils/request-abort.util.ts`)을 abort한다. Gemini·S3 호출은 `getRequestAbortSignal()`을 넘기고 `throwIfRequestAborted()`로 확인한다. 취소 오류(`isRequestCancellationError`)는 fallback·로깅 없이 다시 던진다.
- **Gemini 호출**: chat의 `ChatGeminiCaller`(`callGeminiText`/`callGeminiJson`/`callGeminiJsonWithImage`. 일반 채팅 프롬프트는 `ChatService.callGeminiText`가 날짜를 계산해 `buildChatTextPrompt`로 조립한다), home의 `callGeminiJsonWithImage`는 프롬프트·설정만 만들고 `GeminiClient`에 넘긴다. 모델은 `GEMINI_MODEL`(이미지는 `GEMINI_IMAGE_MODEL` 우선) → fallback env → `gemini-2.5-flash-lite` 순이고 404·429·5xx·타임아웃일 때만 다음 모델로 넘어간다. `responseSchema`는 쓰지 않고 호출부가 결과를 검증한다.
- **메뉴 데이터 모델**: `menu.user`가 null이면 공용 메뉴(`data_source=0`), 아니면 개인 메뉴(`data_source=1`). 삭제는 `is_deleted=1` soft delete. 공용 메뉴명의 `(식약처_음식)`·`(식약처_가공)` 접두어는 응답에서 `stripPublicMenuSourcePrefix`로 지운다. 검색은 `search_name`·`canonical_name`(별칭 정규화)을 함께 쓴다.
- **섭취 영양 계산**: 기록량은 `meal_menu.quantity`(g/ml), 영양값은 `menu.weight` 기준. 배수는 `getRecordedWeightMultiplier(quantity, weight)`이고 weight가 0이면 0.
- **음식 사진 인식**: home·chat이 각자 Gemini 1차 인식(프롬프트·응답 형식이 다르고 chat은 위치 보정 포함)을 한 뒤 `FoodImageMenuMatcher.match()`로 매칭한다. 후보 수집(벡터, 로컬 점수, 브랜드, 제품명 정확 일치, 개인·자주 먹은 메뉴, 일반 선호 메뉴: 밥·달걀후라이·찐고구마·정제염 `PREFERRED_REFINED_SALT_MENU_ID=219056`) → 이미지+후보로 Gemini rematch → 누락분 로컬 보충 → 개인 메뉴 우선 치환 → 중복 제거. 공용 메뉴 목록은 `FoodImageMenuCatalog`의 TTL 캐시(`FOOD_IMAGE_PUBLIC_MENU_CACHE_TTL_MS`)이고, chat 로컬 메뉴 매칭(벡터 검색이 꺼졌을 때, 메뉴판·피드백·자연어 식사 기록의 벡터 실패 대체)도 이 목록을 쓴다. 메뉴판·채팅 추천 쪽은 `(식약처_음식)`만 거른다(#52).
- **식당 메뉴 추천**: `RestaurantService`가 `ChatRestaurantMenuRanker`(chat provider, `ChatModule`이 export. #68에서 `ChatService` 묶음 06을 옮김)의 `getRestaurantRecommendationUserContext`로 입력을 만들고 `rankRestaurantMenusByFilter`로 세 필터 순위를 한 번에 받아 저칼로리>단백질>균형 순으로 중복을 빼고, 입력 해시 키로 24시간 메모리 캐시한다. 실패하면 규칙 기반이고 캐시하지 않는다. 규칙 기반 순위(`fallbackRankings`)와 필터 간 배정(`assignRecommendations`)은 순수 함수 `src/restaurant/restaurant-recommendation-ranking.util.ts`이고 손계산 테스트가 있다(핵심 범위, #68).
- **카카오 장소 → 식당**: `/brands`는 수집 식당을 찾고, 개인 식당은 장소명·추정 메뉴가 있으면 가상 `restaurant_id`(100000000 이상), 없으면 null. 지점 메뉴는 `restaurant_branch` + 영양정보 없는 `restaurant_branch_menu`(`docs/kakao-restaurant-branch-import.md`). 개인 식당 `/detail`은 정규화 메뉴명으로 `restaurant_menu_nutrition_estimate`에 잇는다(`docs/kakao-menu-nutrition-estimate.md`). 메뉴의 `nutrition_source`(브랜드 `official`·개인 `estimated`)는 `toResponse` 호출 경로에서 정한다. 메뉴 분류 `restaurant_menu_classification`(`docs/kakao-menu-classification.md`)은 아직 API가 읽지 않는다.
- **채팅 대화 기억**(`ChatConversationMemory`): `chat_history`가 원본이고 3시간 공백으로 `chat_conversation_session`을 나눈다. 닫힌 세션은 백그라운드에서 요약하고, 7일 지난 요약은 `chat_user_memory.profileTraits`로 압축한다. "사용자 직접 진술:"로 시작하는 항목만 장기 기억에 남긴다.
- **벡터 검색**: `VECTOR_SEARCH_ENABLED`가 켜지고 `MenuVectorService`가 주입됐을 때만(`@Optional()`) 쓴다. 꺼지면 로컬 문자열 유사도로 대체한다. 대상은 공용 메뉴뿐이다.

## X를 바꾸면 Y도

- 컨트롤러 경로·DTO·응답 형태를 바꾸면 → 계약 스냅샷이 깨진다(`src/contract`). 의도한 변경일 때만 `npm test -- --runInBand src/contract -u`로 갱신하고 PR 본문에 바뀐 스냅샷과 이유를 적는다. 웹의 손으로 쓴 응답 타입(`apps/web/src/shared/api/types/`)도 같이 본다(웹이 생성 타입으로 바뀌기 전까지, #8).
- 컨트롤러·DTO·Swagger 데코레이터(`@ApiProperty`, `src/decorators/*-api-response-decorator.ts` 등)를 바꾸면 → 루트에서 `make generate` 후 `packages/api-types`의 생성물(`openapi.json`·`src/schema.gen.ts`)을 같은 PR에 커밋한다. 빠뜨리면 `make generate-check`(CI)가 실패한다. 커밋하지 않은 생성물도 실패로 세므로 커밋한 뒤 `make check`를 돌린다. 응답 래퍼·에러 형식이 바뀌면 `packages/api-types/src/index.ts`의 `ApiSuccess`·`ApiError`도 고친다.
- 응답 DTO 필드에 DB nullable 컬럼이나 null 초기값(`= null`)을 넣으면 → `@ApiProperty`에 `nullable: true`, 키가 빠질 수 있으면 `required: false`. 커밋된 `openapi.json`과 실제 응답이 다르면 `src/contract/response-contract.spec.ts`(body를 문서 스키마로 검사)가, 상태 코드·래퍼 `required`가 다르면 `src/contract/openapi-document.spec.ts`가 실패한다. 성공 응답이 없거나 302로 보내는 라우트를 추가하면 `openapi-document.spec.ts`의 `NO_SUCCESS_ROUTES`·`REDIRECT_ROUTES`에 넣는다.
- Swagger 문서 설정(제목·인증 방식)은 `src/swagger/swagger-config.ts` 한 곳이다. 서버 `/api`(`main.ts`)와 추출 스크립트(`scripts/generate-openapi.ts`)가 함께 쓴다.
- `src/main.ts`의 전역 pipe·filter·interceptor를 바꾸면 → `src/contract/response-contract.spec.ts`와 `test/db/db-test-app.ts`의 같은 설정도 맞춘다.
- `src/config/typeorm.config.ts`의 연결 옵션(`timezone`·`dateStrings`·`connectorPackage` 등)을 바꾸면 → `test/db/db-test-config.ts`의 `buildDbTestDataSourceOptions`도 맞춘다(테스트는 `.env`를 읽지 않으려고 이 설정을 import하지 않고 따로 둔다). 날짜 컬럼을 추가·변경하는 마이그레이션은 `test/db/__snapshots__/schema-date-columns.db-spec.ts.snap`이 깨진다. 의도한 변경이면 `-u`로 갱신한다.
- 빈 DB에서 실패하는 데이터 전용 마이그레이션(운영 데이터 행 수를 확인하는 것)을 추가하면 → `make backend-db-test`가 실패한다. DDL이 없는지 확인하고 `test/db/global-setup.ts`의 `SKIPPED_DATA_MIGRATIONS`에 이름을 더한다.
- 로그인·토큰 응답(`/userAuth/kakao/callback`, `/userAuth/apple/callback`, `/commonAuth/refresh`, `/commonAuth/signout`)을 바꾸면 → `apps/mobile/features/auth/api/authTokenApi.ts`, `apps/mobile/src/shared/api/apiClient.ts`(401 → refresh 재시도), `apps/mobile/src/shared/api/bridge/requestFromWeb.ts`(signout에 refreshToken을 붙임)를 같이 본다. 스토어에 깔린 옛 앱이 같은 응답을 기대한다.
- `ChatService`에서 provider를 새로 떼면 → `chat.module.ts` providers에 등록하고 `chat.module.spec.ts`에 주입 검사를 더한다. provider 생성자 인자를 바꾸면 그 provider를 `new`로 만드는 spec도 고친다(`ChatGenericMenuMatcher`·`ChatRecommendationCandidateFinder`: 자기 spec 2개, 아래 `ChatService` spec 중 `chat.service.spec.ts`·`vector-fallback`·`menu-board-local-match`, `chat-meal-recorder.spec.ts`. 필드 이름을 바꾸면 `Object.create(ChatGenericMenuMatcher.prototype)`에 필드를 직접 넣는 `src/food-image/food-image-callers.spec.ts`도). `ChatImageAnalyzer`·`ChatManagementContextBuilder`: `new`로 만드는 `chat.service.spec.ts`·`vector-fallback`·`menu-board-local-match`(`ChatManagementContextBuilder`는 이 셋만), 필드를 직접 넣는 `Object.create(...prototype)` spec(`ChatImageAnalyzer`: `chat-external-clients.spec.ts`·`chat.service.data-bugs.spec.ts`·`src/food-image/food-image-callers.spec.ts`, `ChatManagementContextBuilder`: `src/utils/bmr.util.spec.ts`). `ChatRecommendationPresenter`·`ChatMealFeedbackBuilder`: 자기 spec(`chat-recommendation-presenter.spec.ts`·`chat-meal-feedback-builder.spec.ts`)과 `new`로 만드는 `chat.service.spec.ts`·`vector-fallback`·`menu-board-local-match`(`ChatMealFeedbackBuilder`는 `ChatGenericMenuMatcher`·`ChatRecommendationPresenter` 인스턴스를 받으므로 그 둘의 생성자가 바뀌어도 이 셋을 본다). `ChatRestaurantMenuRanker`: 필드를 직접 넣는 자기 spec(`chat-restaurant-menu-ranker.spec.ts`)과 DI 검사 `chat.module.spec.ts`·`src/restaurant/restaurant.module.spec.ts`. 이름·메서드를 바꾸면 `RestaurantService`와 위치만 맞춰 mock을 넘기는 `restaurant.service.spec.ts`(`createMenuRanker`)도 본다. `ChatService` 생성자 인자 순서가 바뀌면 `new ChatService(...)`로 만드는 spec(`chat.service.spec.ts`·`chat.service.vector-fallback.spec.ts`·`chat.service.meal-time.spec.ts`·`chat.service.menu-board-local-match.spec.ts`)과, 필드를 직접 넣는 `Object.create(ChatService.prototype)` spec(`chat.service.text-prompt.spec.ts`·`chat-external-clients.spec.ts`)도 고친다. `ChatController` 생성자에 provider를 더하면 계약 테스트 `src/contract/response-contract.spec.ts`의 테스트 모듈 providers에도 mock을 넣는다(빠지면 DI가 실패해 계약 테스트 전체가 깨진다).
- lint 검사 대상 glob(`{src,apps,libs,test}/**/*.ts`)을 바꾸면 → `package.json`의 `lint`(`--fix`)와 루트 `Makefile`의 `backend-lint`(검사만) 두 곳을 같이 고친다. 대상 파일은 `eslint.config.mjs`가 아니라 이 glob이 정한다.
- 공용 메뉴를 바꾸는 코드를 추가하면 → `FoodImageMenuCatalog.invalidatePublicMenus()`를 부른다.
- `RestaurantService.numberValue`의 변환 규칙을 바꾸면 → 같은 본문인 `restaurant-recommendation-ranking.util`의 `numberValue`도 바꾼다(다르면 순위에 쓴 값과 응답 값이 어긋난다). 순위 규칙을 바꾸면 그 util spec의 손계산 기대값을 다시 계산한다.
- `utils/branch-menu-name.util`의 키 규칙을 바꾸면 → 개인 식당 영양 추정값을 다시 적재해야 한다. `utils/menu-classification-key.util`을 바꾸면 → 메뉴 분류를 다시 적재해야 한다(둘 다 실행은 허락 후).
- `scripts/*restaurant-nutrition*`를 바꾸면 → `docs/`의 영양 추정 프로토콜·벤치마크·프롬프트 데이터 경계 문서도 고친다.
- `deploy/deploy-ec2.sh`를 바꾸면 → `deploy/test-deploy-ec2.sh`(`make backend-deploy-test`)와 `docs/deployment.md`도 고친다. 서버 경로(`/home/ubuntu/melo-backend`, pm2 앱 `main`)를 바꾸면 운영 서버도 같이 옮겨야 하므로 사용자에게 먼저 알린다.
- `deploy/migrate-ec2.sh`·`deploy/prod-migrate.sh`를 바꾸면 → `deploy/test-migrate-ec2.sh`(`make backend-migrate-test`)와 `docs/deployment.md` "DB 마이그레이션"도 고친다. 두 스크립트가 같은 `migration:show` 출력 형식(`[X] <id> <이름>`·`[ ] <이름>`)을 읽으므로 typeorm 메이저 버전을 올리면 형식부터 확인한다.
- `src/config/typeorm.datasource.ts`의 `.env` 읽기(`dotenv/config`)나 `dist/...` 경로(cwd 기준)를 바꾸면 → `deploy/migrate-ec2.sh`(cwd `apps/backend` + `DOTENV_CONFIG_PATH=shared/.env`)가 그대로 동작하는지 본다.
- 엔티티에 컬럼을 추가·삭제하는 마이그레이션을 만들면 → 배포 순서(확장·축소 두 단계)를 PR 본문에 적는다(`docs/deployment.md` "배포와 마이그레이션 순서").
- tar에 넣는 내용(`deploy/pack-release.sh`)이나 런타임에 `dist` 밖 파일을 읽는 코드를 추가하면 → `make backend-release`로 만든 tar를 풀어 `node dist/main`이 뜨는지 확인한다(`.env`·인증서 같은 서버 전용 파일은 tar가 아니라 서버 `shared/`에 둔다).
- 환경변수를 추가·변경하면 → 읽는 코드(대부분 `process.env.*`를 직접 읽는다. DB는 `src/config/typeorm.config.ts`)와 `.env.example`(값 없이 이름만), `apps/backend/README.md`의 환경변수 예시를 같이 고친다. 비밀값은 루트 `CLAUDE.md` "구현 원칙 > 설정은 환경변수로"를 따른다.
- 루트 `package.json`의 `overrides`(NestJS 10이 정확한 버전으로 고정한 `multer`·`body-parser`·`lodash`·`js-yaml`의 취약점 수정 버전, #25)를 바꾸면 → npm 10.8.2는 workspaces에서 기존 lock 노드에 overrides를 반영하지 않는다. 바꾼 부모 아래 노드를 "백엔드만 workspace로 둔 임시 폴더에서 처음부터 푼 lock"의 같은 항목으로 바꾸고 `make backend-deps-check`(`make check`에 포함)로 확인한다(경위는 #25). `npm dedupe`는 이 노드를 원래 버전으로 되돌리므로 쓰지 않는다. `npm ls -w apps/backend`가 이 노드를 `invalid`로 표시하는 것은 이 때문이다. `multer`·`body-parser`는 `apps/backend/package.json`의 직접 의존성 범위도 같은 버전으로 맞춘다. NestJS 11로 올리면 overrides가 아직 필요한지 보고 필요 없으면 지운다.
- `mysql2`를 3.26 이상으로 올리면 → 3.26부터 TLS 없는 연결에서 `caching_sha2_password`의 서버 공개키 조회를 기본으로 막는다(`allowPublicKeyRetrieval`). `src/config/typeorm.config.ts`에 `ssl`이 없어 RDS 인증 캐시가 빈 상태에서 연결이 거부될 수 있으므로, RDS 연결 방식(TLS 또는 이 옵션)을 사용자와 먼저 정한다. 그때까지 `~3.25.0`을 유지한다(#25).

## 데이터·스키마 메모

- `authority`(USER/ADMIN/TESTER), `sign_with`(KAKAO/APPLE/LOCAL) 시드는 마이그레이션에 없다. 새 DB에는 수동으로 넣는다.
- 메뉴 import CSV는 23열 표준(`총중량` 포함, 수집 규칙 문서 2절). 수집 데이터는 `apps/backend/brand-nutrition/`(git 제외)에 둔다. 저장소에 없어 worktree에는 생기지 않으므로 메인 체크아웃 쪽 절대 경로를 스크립트 인자로 넘긴다(import·벤치마크 스크립트는 CSV 경로를 인자로 받는다). 아직 옛 menu-ranker 체크아웃에만 있으면 사용자에게 위치를 묻는다.
- `dist/`, 커버리지, `benchmark-results/`, 로컬 캐시는 사용자가 요청하고 이미 추적 중인 종류일 때만 커밋한다.
