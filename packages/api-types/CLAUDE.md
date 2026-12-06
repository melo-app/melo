# packages/api-types

백엔드 Swagger에서 만든 API 타입 패키지(`@melo/api-types`). 파일 역할·생성 흐름·쓰는 법은 이 폴더 `README.md`.

- `openapi.json`·`src/schema.gen.ts`는 생성물이다. 고치지 말고 백엔드 컨트롤러·DTO·Swagger 데코레이터를 고친 뒤 `make generate`를 실행한다(훅이 편집을 막는다).
- 생성 타입이 실제 응답과 다르면 데코레이터를 고쳐야 한다. 데코레이터만 고쳐도 런타임 계약은 바뀌지 않지만, 문서·생성 타입은 바뀐다. 보조 타입(`src/index.ts`)으로 덮어쓰지 않는다. 예외는 공통 래퍼(`ApiSuccess`·`ApiError`)뿐이다.

## X를 바꾸면 Y도

- `src/index.ts`의 보조 타입을 바꾸면 → `test/helpers.check.ts`의 기대값과 `README.md` "쓰는 법"을 같이 고친다.
- 생성 옵션(`scripts/generate.mjs`)이나 `apps/backend/scripts/generate-openapi.ts`를 바꾸면 → `make generate` 후 생성물 diff를 PR 본문에 요약한다.
- 문서에 새 OpenAPI 키워드(예: `discriminator`, `anyOf`)가 생기면 → 백엔드 `src/contract/openapi-conformance.helper-spec.ts`가 지원하는지 본다(지원하지 않는 `type`은 위반으로 센다).
- 백엔드 공통 응답 형식(`ResponseTransformInterceptor`·`CustomHttpExceptionFilter`)이 바뀌면 → `ApiSuccess`·`ApiError`.
