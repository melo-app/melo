// LoggingInterceptor가 요청마다 남기는 [REQUEST] console.log를 숨긴다(jest setupFilesAfterEnv).
// console.warn·console.error는 그대로 보여 실패 원인을 가리지 않는다.
beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
