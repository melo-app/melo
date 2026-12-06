# @melo/api-types

백엔드(`apps/backend`) Swagger 문서에서 만든 API 타입. 웹·앱이 `import type`으로 쓴다. 빌드 없이 TS 원본(`src/index.ts`)을 그대로 쓴다.

## 파일

| 파일 | 역할 | 수정 |
|---|---|---|
| `openapi.json` | 백엔드 Swagger(OpenAPI 3) 문서. 키를 알파벳순으로 정렬해 diff가 안정적이다 | **생성물**. `make generate` |
| `src/schema.gen.ts` | `openapi.json`에서 만든 TS 타입(`paths`·`operations`·`components`) | **생성물**. `make generate` |
| `src/index.ts` | 생성 타입을 꺼내는 보조 타입(`ApiData`·`ApiSuccess`·`ApiError` 등) | 손으로 관리 |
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
2. `openapi-typescript`가 `openapi.json`을 `src/schema.gen.ts`로 바꾼다(`--empty-objects-unknown`: 속성 없는 `ResponseDto`가 `Record<string, never>`가 되어 `data`가 `never`로 바뀌는 것을 막는다).

문서는 데코레이터(`@ApiProperty`, `src/decorators/*-api-response-decorator.ts` 등)를 손으로 붙여 만든다. 따라서 데코레이터가 실제 응답과 다르면 생성 타입도 실제와 다르다. 실제 응답 형태는 계약 스냅샷 테스트(`apps/backend/src/contract/`)가 별도로 지킨다.

## 쓰는 법

```ts
import type { ApiData, ApiSuccess, ApiRequestBody, ApiError, Schema } from '@melo/api-types';

type Profile = ApiData<'/profile/getProfile', 'get'>;             // ProfileResponseDto
type ProfileRes = ApiSuccess<'/profile/getProfile', 'get'>;       // { message; statusCode; data: Profile }
type BrandsReq = ApiRequestBody<'/restaurant/brands', 'post'>;    // RestaurantBrandsRequestDto
type Menu = Schema<'MenuResponseDto'>;
```

- **성공 응답** `{message, statusCode, data}`: 백엔드 `ResponseTransformInterceptor`가 감싼다. Swagger 데코레이터에 `required`가 없어서 생성 타입에서는 세 키가 선택 속성(`?`)이다. `ApiSuccess`는 세 키를 필수로 바꾸고, `ApiData`는 `data`에서 `undefined`를 뺀다.
- **에러 응답** `{message, statusCode, error}`: 전역 `CustomHttpExceptionFilter`가 만든다. `message`는 보통 문자열이지만 검증 실패(400)이면 문자열 배열이다(`ApiError`).
- 문서에 성공 응답 스키마가 없는 엔드포인트(`GET /`, `/health`, 카카오·애플 로그인 리다이렉트, `POST /adminAuth/signin`)는 `ApiData`·`ApiSuccess`가 `never`다.
- data가 항상 null인 엔드포인트(`NullApiResponse` 데코레이터, 예: `/home/registerMeal`)는 문서에 타입 없이 적혀 생성 타입이 `unknown`이다. `ApiData`는 이를 `null`로 바꾼다.

### 한계(데코레이터 보강은 #8)

- 데코레이터가 nullable을 적지 않은 DTO는 핸들러가 null을 돌려줘도(인터셉터가 `data ?? null`로 보낸다) 타입에 null이 없다.
- multipart 파일 필드(`format: binary`)는 `string`으로 나온다. 업로드 본문(FormData)에는 `ApiRequestBody`를 그대로 쓰지 않는다.
