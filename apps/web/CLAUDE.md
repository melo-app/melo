# apps/web

React 19 + Vite 웹. 사용자가 보는 화면 대부분이 이 웹이고, 앱(`apps/mobile`)의 WebView 안에서 돈다. 프로젝트 전체 규칙은 루트 `CLAUDE.md`, 검사·개발 서버 명령은 루트 `README.md`(`make web-build`·`make web-lint`·`make web-dev`).

<!-- 초안: 코드 분석으로 썼다(#6). 프론트 담당자 확인 전이다. -->

## 먼저 알 것

- **웹은 배포하면 모든 앱 버전에 바로 적용된다**(Vercel). 앱은 스토어에 깔린 옛 버전이 남는다. 그래서 웹이 새 브리지 기능을 쓸 때는 앱이 지원하는지 먼저 확인한다(아래 "앱 ↔ 웹 연결").
- **API는 거의 모두 앱을 거친다.** `appApi`/`appApiData`가 브리지(`API_REQUEST`)로 앱에 요청을 넘기고, 앱이 토큰을 붙여 백엔드를 부른다. 웹은 로그인 토큰을 갖지 않는다. 앱 밖 브라우저에서는 `APP_BRIDGE_UNAVAILABLE`로 실패한다.
- 브라우저에서 직접 부르는 것은 카카오 웹 로그인(`/auth/kakao/login`·`/callback`, `features/kakao-web-auth`)과 그 뒤 화면(가입·구독 코드·추천 칼로리)뿐이다. `webApi`가 `VITE_API_BASE_URL`로 fetch하고, 토큰은 메모리(`webAuthApi.ts`)에만 둔다. `platformApi`는 앱이면 브리지, 아니면 fetch.
- 서버로 보내는 날짜의 형식·기준 시간대는 요청 없이 바꾸지 않는다. 백엔드는 서버 로컬 시간과 KST 계산이 섞여 있고, 웹·앱이 지금 동작에 맞춰져 있다(`apps/backend/CLAUDE.md`). 웹에서 보정하는 위치는 아직 특정하지 못했다(확인 필요).

## 폴더 구조

```
src/main.tsx            QueryClientProvider·Toast·ErrorBoundary, Sentry 초기화
src/App.tsx             카카오 웹 로그인 경로만 따로 그리고, 나머지는 StackflowRuntime(지연 로딩)
src/router/path.ts      모든 화면 경로(PATH). pathHelpers.ts가 쿼리 문자열을 만든다
src/features/<기능>/    api/ · hooks/{queries,mutations}/ · stores/ · components/ · pages/ · styles/ · types/ · utils/ · constants/
src/shared/api/         apiClient(appApi·webApi·platformApi), queryClient, 오류 문구 표, DTO 타입(types/: 생성 타입 별칭·endpoint 타입)
src/shared/api/bridge/  앱 브리지: nativeBridge.ts(송수신), nativeBridge.types.ts(메시지 계약)
src/shared/navigation/  Stackflow 설정(stackflowRouter.tsx), 앱 탭 구성(appTabConfig.ts), 앱 → 웹 내비게이션 명령
src/shared/commons/     공용 UI(버튼·바텀시트·토스트·스켈레톤 등)
src/shared/guards/      무료 사용자 기능 제한(featureGuard.ts)
src/shared/analytics/   Amplitude 이벤트   src/shared/monitoring/  Sentry
```

경로 별칭 `@/*` → `src/*`. import 정렬은 eslint `simple-import-sort`가 오류로 잡는다.

## 상태·라우팅·API

- **서버 상태**: TanStack Query. 기능마다 `hooks/queries/*.queryKey.ts`에 키를 모으고 `use*Query`·`use*Mutation` 훅으로 감싼다. 기본 오류 타입은 `AppApiError`(`shared/api/types/global.d.ts`). 앱이 백그라운드에서 돌아오면 `initQueryClientLifecycleSync`가 focus·online 상태를 다시 맞춘다.
- **클라이언트 상태**: zustand(`shared/stores/`, `features/*/stores/`). 일부는 localStorage에 저장한다.
- **화면 스택**: Stackflow. `stackflowRouter.tsx`의 `ACTIVITIES`(컴포넌트)와 `ACTIVITY_ROUTES`(경로)가 화면 등록부이고, `historySyncPlugin`이 URL과 스택을 맞춘다. 화면 이동은 이 파일의 `navigate`를 쓴다. 바텀시트 화면은 `BOTTOM_SHEET_ACTIVITY_NAMES`에 넣는다.
- **API 함수**: `features/*/api/*.ts`에서 `appApiData({ endpoint, method, body | params })`. 타입 인자를 쓰지 않는다. endpoint 문자열(리터럴)과 method로 요청 body·query와 응답 data 타입이 생성 타입(`@melo/api-types`)에서 정해진다(`shared/api/types/apiEndpoint.types.ts`, #27). endpoint를 상수 객체에 두면 `as const`를 붙인다(안 붙이면 `string`이 되어 타입 오류). 실패하면 `AppApiError`를 던지고 화면 문구는 `apiErrorMessage.ts`의 표로 정한다. 화면을 떠나면 진행 중 요청을 취소한다(`screenRequestCancellationPlugin` → 앱에 `API_CANCEL`).
- **응답 타입**: `shared/api/types/api.response.dto.ts`가 생성 타입의 별칭(`Schema<"…">`)을 화면이 쓰는 이름으로 모은다. 새 응답 타입은 손으로 쓰지 않는다. 웹 전용으로 좁힌 타입은 같은 파일 "웹 전용" 절에만 둔다: 채팅 응답 union(생성 타입은 `chat_category`가 string, 좁히는 곳은 `features/chat/api/chat.api.ts`의 `toChatResponse`·`toChatHistory`뿐이고 사진 업로드 API도 `toChatResponse`를 쓴다), 캘린더·30일 분석의 mode별 타입. 요청 DTO(`api.request.dto.ts`)는 아직 손으로 쓰지만 호출부에서 생성 타입으로 검사된다.
- **생성 타입이 실제와 다를 때**: 생성 타입은 고치지 않고(`packages/api-types`는 백엔드 데코레이터가 원본) 호출부에서 `as ApiRequestBody<…>` 등으로 맞추되, 이유를 주석으로 남긴다(예: 요청 DTO의 `@IsOptional` 필드가 문서에는 필수, 이슈 #27 목록).

## 빌드·배포·환경변수

- Vercel이 빌드·배포한다(`vercel.json`은 모든 경로를 `index.html`로 rewrite). 빌드 명령은 `npm run build`(`tsc -b && vite build`). `make check`의 `web-build`가 같은 명령을 돈다.
- `VITE_*`(`.env.example` 참고)는 번들에 그대로 들어가는 공개값이다. Amplitude 키는 개발 서버면 `VITE_DEV_*`, 빌드면 `VITE_PROD_*`. Sentry는 빌드에서 `VITE_SENTRY_DSN`이 있을 때만 켜지고 `VITE_VERCEL_ENV`를 environment로 쓴다.
- `SENTRY_AUTH_TOKEN`(비밀값, `VITE_`가 아니라 번들에 안 들어감)이 있는 빌드만 소스맵을 올린다. 업로드가 실패해도 빌드는 계속한다(`vite.config.ts`).
- React·Amplitude·Sentry는 `vite.config.ts`의 `VENDOR_CHUNKS`로 `vendor-*` 청크에 따로 묶는다(첫 화면에서 정적으로 불러오는 모듈만, #29). 큰 라이브러리를 첫 화면에 추가해 청크 경고가 다시 나면 여기에 넣는다.
- 새 배포 뒤 옛 청크를 못 받으면 `vitePreloadError.ts`가 새로고침 토스트를 띄운다.

## 앱 ↔ 웹 연결

계약의 원본은 두 타입 파일이다: 웹 `src/shared/api/bridge/nativeBridge.types.ts` ↔ 앱 `apps/mobile/src/shared/api/bridge/bridge.types.ts`. 둘을 기계로 비교하는 검사는 없다.

- 웹 → 앱: `window.ReactNativeWebView.postMessage(JSON.stringify({ id, type, payload?, context? }))`. 요청-응답형은 `id`로 짝을 맞추고 기본 1분 뒤 `BRIDGE_TIMEOUT`.
- 앱 → 웹 응답: `{ id, type: "API_RESPONSE" | "API_ERROR", payload }`를 `message` 이벤트(window·document)로 받는다.
- 앱 → 웹 신호: `MELO_WEB_NAVIGATION_COMMAND`(탭 경로 동기화·뒤로가기, `webNavigationCommand.ts`), `MELO_APP_FOREGROUND`, `MELO_APP_UPDATE_READY`(+`window.__MELO_APP_UPDATE_READY__`), `window.__MELO_APP_ENTRY__`(앱이 연 첫 문서일 때만 시작 탭으로).
- 앱 기능 확인: `APP_DEVICE_INFO_REQUEST` 응답의 `supportedFeatures`(`AppFeature`). OTA 업데이트는 앱 버전을 바꾸지 않아서 버전 대신 이 목록으로 구분한다. 목록이 없는 옛 앱은 아무것도 지원하지 않는 것으로 본다(`useNativeAppFeature`).
- 탭바는 앱이 그리고 구성은 웹이 정한다(`TAB_CONFIG_SET`의 `tabs`, 옛 앱은 `optionalTabs`만 읽는다).

## X를 바꾸면 Y도

- 브리지 메시지(`type`·payload 필드)를 추가·변경하면 → 앱 `bridge.types.ts`, 검증 `handleWebMessage.ts`의 `isWebToAppMessage`, 처리 분기를 같이 고친다. 옛 앱이 모르는 메시지면 → 앱에 `AppFeature` 값을 추가하고(앱 `resolveAppDeviceInfo`의 `supportedFeatures`, 웹 `AppFeature` 타입) 웹은 지원할 때만 보낸다. 기존 필드는 지우거나 뜻을 바꾸지 않는다.
- `PATH`에 화면을 추가하면 → `stackflowRouter.tsx`의 `ACTIVITIES`·`ACTIVITY_ROUTES`에 등록한다(타입이 둘의 키를 맞추게 한다). 탭 첫 화면 경로를 바꾸면 → `appTabConfig.ts`의 `APP_TAB_PATHS`와 앱 `appTabNavigation.ts`의 `TAB_PATH_MAP`도.
- 앱 탭 이름(`AppTabName`)을 추가·변경하면 → 앱 `appTabNavigation.ts`(`TAB_PATH_MAP`, `normalizeTabConfig`)와 앱 탭 레이아웃(`app/(tabs)/`)도. 모르는 탭은 옛 앱이 버린다.
- 브라우저에서 여는 경로(`/auth/kakao/*`, `/settings/feedback` 등)를 바꾸면 → 백엔드 카카오 웹 리다이렉트 설정과 앱 `app.config.ts`의 Android `intentFilters`(`/settings/feedback`)·`public/.well-known/assetlinks.json`을 확인한다.
- 백엔드 응답을 바꾸는 PR이면 → `make generate` 후 `make web-build`(타입 검사)가 바뀐 응답을 쓰는 화면을 잡는다. 채팅 응답 union·mode별 타입(`api.response.dto.ts` "웹 전용")은 기계 검사가 없으니 직접 맞춘다.
- `VITE_*`를 추가하면 → `.env.example`, Vercel 환경변수(사용자 단계), 이 파일의 환경변수 줄.

## 알려진 문제

- Vercel이 workspaces 루트 `package-lock.json`으로 설치·빌드하는지 아직 확인하지 않았다(전환 #7. 지금 배포는 기존 저장소).
