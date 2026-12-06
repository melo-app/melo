# @melo/api-types

백엔드(`apps/backend`) Swagger 문서에서 만든 API 타입. 웹·앱이 `import type`으로 쓴다. 빌드 없이 TS 원본(`src/index.ts`)을 그대로 쓴다.

## 파일

| 파일 | 역할 | 수정 |
|---|---|---|
| `openapi.json` | 백엔드 Swagger(OpenAPI 3) 문서. 키를 알파벳순으로 정렬해 diff가 안정적이다 | **생성물**. `make generate` |
| `src/schema.gen.ts` | `openapi.json`에서 만든 TS 타입(`paths`·`operations`·`components`) | **생성물**. `make generate` |
| `src/index.ts` | 생성 타입을 꺼내는 보조 타입(`ApiData`·`ApiSuccess`·`ApiError` 등) | 손으로 관리 |
| `scripts/generate.mjs` | `openapi.json` → `src/schema.gen.ts` 생성(openapi-typescript Node API) | 손으로 관리 |
| `test/helpers.check.ts` | 보조 타입이 기대한 모양을 꺼내는지 컴파일 시점에 확인 | 손으로 관리 |

생성물은 직접 고치지 않는다(Claude Code 훅이 편집을 막는다).

## 규칙: 컨트롤러·DTO·데코레이터를 바꾸면 → `make generate` 후 생성물 커밋

```sh
make generate         # 백엔드 Swagger → openapi.json → src/schema.gen.ts
make generate-check   # 커밋된 생성물이 최신인지 검사(make check 맨 앞, CI 포함)
make api-types-typecheck
```

`generate-check`는 `make generate`를 다시 돌린 뒤 생성 파일에 git 변경(커밋하지 않은 수정 포함)이 있으면 실패한다. 그래서 순서는 데코레이터 수정 → `make generate` → 생성물 커밋 → `make check`다. 커밋 전에 `make check`를 돌리면 생성물이 최신이어도 실패한다.

`make generate`가 하는 일:

1. `apps/backend/scripts/generate-openapi.ts`: Nest **preview 모드**로 `AppModule`을 구성하고 `SwaggerModule.createDocument`만 실행한다. preview 모드는 모듈·컨트롤러 그래프만 만들고 프로바이더 인스턴스는 만들지 않는다. 그래서 DB·Gemini·S3 연결 없이, `.env` 없이도 같은 문서가 나온다. 문서 설정(제목·인증 방식)은 서버 `/api` 화면과 같은 `apps/backend/src/swagger/swagger-config.ts`를 쓴다.
2. `scripts/generate.mjs`가 `openapi-typescript` Node API로 `openapi.json`을 `src/schema.gen.ts`로 바꾼다. 옵션은 두 가지다.
   - `emptyObjectsUnknown`(CLI `--empty-objects-unknown`과 같음): 속성 없는 `ResponseDto`가 `Record<string, never>`가 되어 `data`가 `never`로 바뀌는 것을 막는다.
   - `transform`: multipart 파일 필드(`type: string, format: binary`)를 `Blob`으로 바꾼다. CLI에는 이 옵션이 없어 Node API를 쓴다.

문서는 데코레이터(`@ApiProperty`, `src/decorators/*-api-response-decorator.ts` 등)를 손으로 붙여 만든다. 데코레이터가 실제 응답과 다르면 생성 타입도 실제와 다르므로, 백엔드 계약 테스트(`apps/backend/src/contract/`)가 두 가지로 대조한다.

- `response-contract.spec.ts`: 성공 응답 샘플(실제 DTO 생성자로 만든 값, nullable 컬럼이 모두 null인 샘플 포함)의 HTTP body를 커밋된 `openapi.json` 스키마로 검사한다. 타입·`required`·`nullable`이 다르거나 문서에 없는 키가 있으면 실패한다(`openapi-conformance.helper-spec.ts`, 새 패키지 없이 이 문서가 쓰는 키워드만 지원).
- `openapi-document.spec.ts`: 모든 라우트에 대해 문서의 경로·성공 상태 코드·래퍼 `required`가 Nest 라우트 메타데이터와 같은지 본다.

## 쓰는 법

```ts
import type {
  ApiData, ApiSuccess, ApiRequestBody, ApiResponseBody, ApiError, Schema,
  ApiUploadFileField, ApiUploadFields,
} from '@melo/api-types';

type Profile = ApiData<'/profile/getProfile', 'get'>;             // ProfileResponseDto
type ProfileRes = ApiSuccess<'/profile/getProfile', 'get'>;       // { message; statusCode; data: Profile }
type BrandsReq = ApiRequestBody<'/restaurant/brands', 'post'>;    // RestaurantBrandsRequestDto
type Menu = Schema<'MenuResponseDto'>;
type Health = ApiResponseBody<'/health', 'get'>;                  // { ok: boolean } (래퍼 없음)

// multipart 업로드(앱 브리지의 fieldName·body에 맞춘다)
type FileField = ApiUploadFileField<'/home/uploadMealImage', 'post'>; // 'image'
type Fields = ApiUploadFields<'/home/uploadMealImage', 'post'>;       // { date: string; time: number }
```

- **성공 응답** `{message, statusCode, data}`: 백엔드 `ResponseTransformInterceptor`가 감싼다. 데코레이터가 세 키를 `required`로 적어 생성 타입에서도 세 키가 필수다. `ApiSuccess`는 이 래퍼를, `ApiData`는 `data`를 꺼낸다.
- **에러 응답** `{message, statusCode, error}`: 전역 `CustomHttpExceptionFilter`가 만든다. `message`는 보통 문자열이지만 검증 실패(400)이면 문자열 배열이다(`ApiError`).
- **JSON 성공 응답이 없는 엔드포인트**는 `ApiData`·`ApiSuccess`가 `never`다: `GET /`(text/html 문자열), 카카오·애플 로그인 페이지(302 리다이렉트, `Location` 헤더), `POST /adminAuth/signin`(항상 403). 래퍼 없이 JSON을 주는 `GET /health`는 `ApiResponseBody`로 꺼낸다.
- data가 항상 null인 엔드포인트(`NullApiResponse` 데코레이터, 예: `/home/registerMeal`)는 문서에 `nullable + enum: [null]`로 적혀 `ApiData`가 `null`이다.
- **nullable**: DB nullable 컬럼을 그대로 내보내는 필드는 `T | null`이다(예: `MenuResponseDto.brand`). `MenuSimpleResponseDto`의 `sugars`·`sat_fat`·`trans_fat`·`un_sat_fat`은 키가 항상 있고, 탄수화물·지방이 0 또는 null일 때만 값이 채워진다(그 밖에는 null).
- **multipart 파일 필드**(`format: binary`)는 `Blob`이다. 웹의 `File`은 그대로 넣고, RN은 `{ uri, name, type }`을 `Blob`으로 캐스팅해 `FormData`에 넣는다. 파일 외 필드(`ApiUploadFields`)는 백엔드 요청 DTO 타입 그대로라 숫자는 `number`다. `FormData`는 값을 문자열로 보낸다.

### 알려진 문제(이 패키지 밖, 동작 변경이라 별도 이슈)

- `POST /home/uploadMealImage`의 `time`: 요청 DTO가 `@IsNumber()`만 있고 숫자 변환(`@Type(() => Number)`)이 없어, multipart로 보낸 문자열 `"1"`은 400으로 거절된다. 지금 웹·앱은 이 엔드포인트를 부르지 않는다.

### 한계

- `GET /chat/history`의 `response_payload`는 저장된 채팅 응답 JSON이라 형태가 여러 가지여서 `{ [key: string]: unknown }`이다. `chat_category`로 나눈 타입은 쓰는 쪽(웹)이 정의한다.
- 응답 body 대조(`response-contract.spec.ts`)는 샘플이 있는 엔드포인트(성공 20곳 + null 샘플 6곳)만 한다. 나머지는 라우트 대조(`openapi-document.spec.ts`)와 DTO 감사로 맞췄다. 새 응답 DTO를 추가하면 샘플 케이스를 함께 두는 것이 좋다.
