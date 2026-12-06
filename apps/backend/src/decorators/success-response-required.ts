// 성공 응답 래퍼 `{message, statusCode, data}`의 세 키는 ResponseTransformInterceptor가 항상 보낸다
// (data는 핸들러 반환값이 없으면 null). Swagger 문서에서도 세 키를 required로 적어
// 생성 타입(packages/api-types)이 선택 속성(`?`)이 되지 않게 한다. 문서 메타데이터에만 쓰인다.
export const SUCCESS_RESPONSE_REQUIRED = ['message', 'statusCode', 'data'];
