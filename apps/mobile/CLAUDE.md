# apps/mobile

Expo SDK 54(React Native 0.81, expo-router) 앱. 로그인·토큰, 건강 데이터, 카메라·갤러리, 위치, 탭바만 네이티브로 하고, 나머지 화면은 웹(`apps/web`)을 WebView로 띄운다. 프로젝트 전체 규칙은 루트 `CLAUDE.md`, 검사·Metro 명령은 루트 `README.md`(`make mobile-typecheck`·`make mobile-lint`).

<!-- 초안: 코드 분석으로 썼다(#6). 프론트 담당자 확인 전이다. -->

## 먼저 알 것

- **스토어에 깔린 옛 앱이 계속 돈다.** 네이티브 코드는 스토어 빌드나 OTA 업데이트로만 바뀌고, 웹은 Vercel 배포 즉시 바뀐다. 브리지는 "새 웹 + 옛 앱", "옛 웹 캐시 + 새 앱" 조합 모두에서 동작해야 한다.
- **토큰은 앱만 갖는다.** `expo-secure-store`(`features/auth/store/tokenStore.ts`)에 access·refresh를 저장하고, 웹의 API 요청(`API_REQUEST`)도 앱의 `apiClient`가 토큰을 붙여 대신 보낸다. 웹에 토큰을 넘기지 않는다.
- 서버로 보내는 날짜(걸음 수 기록 등)의 형식·기준 시간대는 요청 없이 바꾸지 않는다. 백엔드는 서버 로컬 시간과 KST 계산이 섞여 있고 웹·앱이 지금 동작에 맞춰져 있다(`apps/backend/CLAUDE.md`).
- `runtimeVersion`이 `appVersion` 정책이라 `app.config.ts`의 `version`이 같은 빌드끼리만 OTA 업데이트를 받는다. 네이티브 모듈·권한·플러그인을 바꾸면 새 스토어 빌드가 필요하다.

## 폴더 구조

```
app/                    expo-router 화면(파일 = 경로)
  _layout.tsx           부팅: 폰트·Sentry, 토큰 확인 → 온보딩 여부(/userAuth/hasUserInfo) → 탭 또는 로그인. 세션 만료 시 로그인으로
  (auth)/               login, kakaoLogin(카카오 인가 WebView), appleLogin(백엔드 /userAuth/apple WebView), admin-login, onboarding(웹 /onboarding)
  (tabs)/               네이티브 탭바. 각 탭은 AppWebViewScreen에 웹 경로를 넘긴다. compare.tsx는 home으로 redirect
  camera-capture.tsx    vision-camera 촬영 화면(웹의 CAMERA_CAPTURE_REQUEST)
  settings/feedback.tsx 웹 /settings/feedback(Android 앱 링크 대상)
features/auth/          로그인 API(authTokenApi.ts), 토큰·마지막 로그인 방식 저장
features/health/        걸음 수: healthStep.ios.ts(HealthKit) / healthStep.android.ts(Health Connect)
src/screens/AppWebviewScreen.tsx   WebView 한 개: URL 결정, 허용 출처, 주입 스크립트, 오류·재시작 처리
src/shared/api/apiClient.ts        axios. 요청마다 Bearer 토큰, 401이면 /commonAuth/refresh 한 번 → 실패하면 토큰 삭제 + 세션 만료 알림. postApi(토큰 붙는 POST)
src/shared/api/publicApi.ts        postPublicApi(토큰 없이 BASE_URL로 바로: 로그인 콜백·refresh)와 생성 타입 연결 타입(ApiPostPath 등)
src/shared/api/bridge/             웹 메시지 처리: bridge.types.ts(계약), handleWebMessage.ts(검증·분기), requestFromWeb.ts(API 대리 요청), sendToWeb.ts(응답 주입)
src/shared/navigation/             탭 이름·경로표(appTabNavigation.ts), 웹이 정한 탭 구성 캐시(tabConfigStore.ts), 웹 내비게이션 명령 스크립트
src/shared/native/                 햅틱, 이미지 미리보기, 위치
plugins/with-health-connect-android.js   Health Connect 설정 config plugin
```

경로 별칭 `@/*` → `apps/mobile/*`(그래서 `@/src/...`, `@/features/...`). `app.json`은 이름만 있고 실제 설정은 `app.config.ts`다.

## API 타입

- 앱이 직접 부르는 API는 `postApi`·`postPublicApi`로 부른다. endpoint 문자열에서 body(`ApiRequestBody`)·query(`config.params`, `ApiQuery`)·응답(`ApiSuccess`) 타입이 정해지고, 문서상 필수인 body·query는 빠뜨리면 타입 오류다. 호출부는 타입 인자를 쓰지 않는다(웹과 같은 방식, #28·#27 "## 결정"). 생성 타입 보조 타입(`@melo/api-types`)은 API 함수 파일(`features/*/api`, `src/shared/api`)에서 쓰고, 화면은 그 함수의 반환 타입을 쓴다.
- 브리지(`requestFromWeb`·`IMAGE_UPLOAD_REQUEST`)는 웹이 보낸 endpoint를 그대로 보내므로 타입을 좁히지 않는다. 앱이 직접 채우는 signout body만 생성 타입으로 검사한다.
- `POST /adminAuth/signin`은 백엔드가 항상 403이라 생성 타입에 성공 응답이 없다. `authTokenApi.ts`의 관리자 로그인 타입은 손으로 쓴 정의로 둔다.
- `@melo/api-types`는 `package.json`에 없지만 workspaces 루트 링크로 해석되고 `import type`이라 번들에 들어가지 않는다.

## WebView와 인증

- 띄우는 주소: `EXPO_PUBLIC_WEB_APP_URL` + 탭 경로. HTTPS만 허용하고 HTTP는 `__DEV__`에서만(로컬 웹 개발 서버). 웹 출처가 아닌 http(s) 링크와 새 창은 외부 브라우저로 연다.
- 탭 WebView가 처음 열 때 문서보다 먼저 주입: `window.__MELO_APP_ENTRY__`(시작 탭으로 열라는 표시). OTA 업데이트를 받아 두면 `__MELO_APP_UPDATE_READY__` + `MELO_APP_UPDATE_READY` 이벤트, 앱이 다시 앞으로 오면 `MELO_APP_FOREGROUND`.
- 웹 요청 처리: `API_REQUEST`는 상대 경로(`/`로 시작, `//` 아님)만 받는다. `/commonAuth/signout`에는 앱이 refreshToken을 body에 넣는다. signout·`/commonAuth/delete`가 끝나면 로컬 세션을 지운다. 응답은 `sendToWeb`이 `message` 이벤트로 주입한다(`API_RESPONSE`/`API_ERROR`, 같은 `id`).
- 카카오: 앱 WebView로 `kauth.kakao.com` 인가 → redirect의 `code`를 `/userAuth/kakao/callback`에 보내 토큰 저장. 애플: 백엔드 `/userAuth/apple` 페이지를 WebView로 열어 토큰을 받는다.

## 빌드·배포·환경변수

- EAS(`eas.json`): `development`(dev client, 내부 배포), `preview`(내부 배포, 채널 `preview`), `production`(빌드 번호 자동 증가, 채널 `production`). `appVersionSource: remote`라 빌드 번호는 EAS가 관리한다. 제출은 `eas submit`의 `production` 프로필. `requireCommit: true`라 커밋하지 않은 변경이 있으면 `eas build`가 커밋을 요구한다(로컬 빌드도 커밋한 상태에서).
- **출시 빌드**(#104): `app.config.ts`의 `version`을 올린 PR이 `main`에 머지되면 `.github/workflows/mobile-release.yml`이 EAS production 빌드를 만든다. iOS는 `--auto-submit`으로 TestFlight까지 올리고(`eas.json`의 `submit.production.ios.ascAppId`와 EAS에 등록한 App Store Connect API 키로 비대화형 제출), Android는 `.aab`만 만든다. 올리는 명령은 `eas build -p ios --profile production --auto-submit`(빌드 → TestFlight)과 `eas build -p android --profile production`(`.aab`만 만듦)이고, 워크플로는 여기에 `--non-interactive`만 더해 돌린다. 손으로 올릴 때도 같은 명령을 메인 체크아웃의 최신 `main`(version을 올린 커밋)에서 사용자 승인 후 쓴다. 워크플로가 이미 빌드한 version이면 다시 돌리지 않는다. 그다음은 사람이 한다: App Store Connect(새 버전 → 빌드 선택 → 출시 노트 → 심사 제출), Play Console(Expo 빌드 페이지에서 `.aab` 받기 → 업로드 → 출시 노트 → 검토 제출). version을 올리지 않은 머지는 빌드하지 않는다(`scripts/release-version.sh`가 push 직전 `main`과 version을 비교, 테스트 `make mobile-release-test`). version을 올린 PR은 머지가 곧 스토어 빌드라 사용자가 직접 머지한다. 실행 직전 승인을 받으려면 GitHub environment `mobile-release`에 Required reviewers를 건다(사용자 단계). 필요한 것: `EXPO_TOKEN`(environment `mobile-release`의 secret 권장, 저장소 secret도 됨), EAS에 등록한 App Store Connect API 키, EAS `production` 환경변수.
- 출시 빌드가 실패하면(사용자 승인 후): 빌드는 성공하고 iOS 제출만 실패했으면 다시 빌드하지 말고 `eas submit -p ios --profile production --id <빌드 ID>`로 제출만 다시 한다. 빌드가 실패했으면 Actions에서 실패한 job을 다시 실행하거나 수동 실행(workflow_dispatch, main, 플랫폼 선택)으로 다시 빌드한다. Actions job을 취소하거나 시간이 넘어도 EAS 서버의 빌드·제출은 따로 계속되므로 다시 돌리기 전에 Expo 대시보드에서 상태를 본다.
- **version 규칙**: 스토어에 낼 때만 올린다(`x.y.z`, 내리면 판정 스크립트가 실패한다). JS만 바뀐 수정은 version을 그대로 두고 OTA로 낸다. `runtimeVersion`이 `appVersion` 정책이라 OTA는 같은 version의 빌드만 받는다. 그래서 네이티브 변경(권한·네이티브 모듈·config plugin·SDK)은 같은 PR에서 version을 올린다. 올리지 않고 머지한 뒤 `main`에서 OTA를 내면 새 네이티브 코드를 기대하는 JS가 옛 빌드에 내려가 크래시한다. 반대로 version을 올린 뒤 출시 전까지 `main`에서 낸 OTA는 새 version에만 가므로, 옛 version 사용자에게 급한 JS 수정을 보내려면 옛 version 커밋에서 OTA를 내야 한다(출시 태그·브랜치는 아직 없다). 이 규칙을 기계로 검사하는 일(fingerprint)은 후속 과제다.
- OTA: `npm run update:production`이 `eas update --channel production`을 올리고 Sentry 소스맵을 올린다. EAS·스토어 쓰기는 루트 규칙대로 사용자 승인 후에만.
- `EXPO_PUBLIC_*`(`.env.example` 참고)는 번들에 그대로 들어가는 공개값이다. 빌드 때는 EAS 환경(`development`/`preview`/`production`)의 변수를 쓴다(확인 필요).
- 로컬 네이티브 실행(`npm run ios`/`android`)은 Xcode·Android Studio가 필요하다. EAS 빌드는 로컬·CI 검사 대상이 아니다.

## X를 바꾸면 Y도

- 브리지 메시지를 추가·변경하면 → `bridge.types.ts`, `handleWebMessage.ts`의 `isWebToAppMessage`(검증)와 처리 분기, 웹 `apps/web/src/shared/api/bridge/nativeBridge.types.ts`를 같이 고친다. 웹이 이 기능을 확인해야 하면 `resolveAppDeviceInfo`의 `supportedFeatures`와 웹 `AppFeature` 타입에 같은 값을 넣는다. 기존 메시지·필드는 옛 웹 캐시를 위해 지우지 않는다.
- 탭 이름·경로(`appTabNavigation.ts`의 `TAB_PATH_MAP`)를 바꾸면 → 웹 `src/shared/navigation/appTabConfig.ts`(`APP_TAB_PATHS`·`APP_TABS`)와 `src/router/path.ts`도.
- 앱 → 웹 이벤트 이름·`window.__MELO_*` 값을 바꾸면 → 웹 `webNavigationCommand.ts`, `AppUpdateToastBridge.tsx`, `analytics.ts`·`useCurrentLocation.ts`(`MELO_APP_FOREGROUND`), `StackflowRuntime.tsx`(`__MELO_APP_ENTRY__`)도.
- 백엔드 API(경로·DTO)가 바뀌어 `make generate`로 생성 타입이 바뀌면 → `make mobile-typecheck`로 `postApi`·`postPublicApi` 호출부와 `appleLogin.tsx`(애플 콜백 응답 타입)를 확인한다. GET 등 POST 밖의 API를 앱이 직접 부르게 되면 `publicApi.ts`에 같은 방식의 함수를 추가한다.
- 토큰 저장 키·refresh 흐름을 바꾸면 → `apiClient.ts`, `requestFromWeb.ts`, `handleWebMessage.ts`의 세션 종료 목록, `app/_layout.tsx`의 부팅 확인을 같이 본다. 백엔드 인증 응답 형태(`data.accessToken`·`data.refreshToken`)는 계약이다.
- 권한·네이티브 모듈·config plugin(`app.config.ts`의 `plugins`, `ios.infoPlist`, `android.permissions`)을 바꾸면 → `version`을 올린 스토어 빌드가 필요하다(OTA로 안 바뀐다). version을 올린 PR이 `main`에 머지되면 바로 스토어 빌드가 돈다(위 "출시 빌드").
- `app.config.ts`의 `version` 줄 형식(최상위 `  version: "x.y.z",` 한 줄)을 바꾸면 → `scripts/release-version.sh`와 `scripts/test-release-version.sh`도 고친다(실제 파일을 읽는 테스트가 먼저 실패한다).
- `eas.json`의 production 빌드·제출 프로필을 바꾸면 → 이 파일 "출시 빌드"와 루트 `README.md` "배포" 표도. 워크플로(`.github/workflows/mobile-release.yml`)를 바꿀 때의 연쇄 수정은 루트 `CLAUDE.md` "X를 바꾸면 Y도".
- 로컬 `eas-cli` 버전을 올리면 → `eas.json`의 `cli.version`과 워크플로의 `eas-version`(지금 18.5.0)도 맞춘다. 로컬과 CI가 같은 CLI로 빌드하게 하려는 것이다.
- `EXPO_PUBLIC_*`를 추가하면 → `.env.example`, EAS 환경변수(사용자 단계), 이 파일.
- 웹 운영 도메인이 바뀌면 → `EXPO_PUBLIC_WEB_APP_URL`, `app.config.ts`의 `APP_LINK_HOST`(Android 앱 링크), 웹 `public/.well-known/assetlinks.json`(Android 앱 링크 검증).

## 알려진 문제

- `.env.example`의 `EXPO_PUBLIC_API_BASE_URL` 예시가 `http://localhost:8080`인데 백엔드 기본 포트는 3000, 이슈별 포트는 `make dev-env`의 `API_PORT`다.
- `package.json`의 `reset-project` 스크립트가 가리키는 `scripts/reset-project.js`가 없다(Expo 템플릿 잔재).
- `npx expo-doctor` 실패 2건: `app.json`과 `app.config.ts`가 함께 있음, Expo SDK 패치 버전 8개가 SDK 54 권장보다 낮음(`expo` 54.0.33 → ~54.0.37 등, #3 PR 본문).
- EAS 빌드가 workspaces 루트 `package-lock.json`으로 설치되는지 아직 확인하지 않았다(전환 #7. 빌드는 이 저장소의 `apps/mobile`에서 한다).
- 앱 폴더에 자체 `.vscode/settings.json`(저장 시 정렬·정리)이 있고 루트 `.vscode`와 설정이 다르다.
