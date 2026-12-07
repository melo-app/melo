// 타임존 묶음(분리 지도 #23의 17) 가운데 ChatService와 provider가 함께 쓰는 KST 날짜·시각 문자열 함수.
// #49 결정(formatKoreaDateTime: ChatService·ChatConversationMemory)과 #60 결정(formatKoreaDate·addDateOnlyDays:
// ChatService·ChatManagementContextBuilder)으로 본문을 바꾸지 않고(들여쓰기만 다름) ChatService에서 옮겼다.
// ChatService에는 기존 this.X 호출부를 위한 한 줄 위임이 남아 있다. 타임존 코드라 요청 없이 고치지 않는다(apps/backend/CLAUDE.md).
// getKoreanWeekday는 ChatService에 남아 있고, 서버 로컬 시각 함수(resolveTargetDate·inferMealTimeFromClock)는 chat-server-clock.util에 있다(#67).
// provider(ChatConversationMemory의 대화 문맥 created_at·세션 요약 시각, ChatManagementContextBuilder의 생리주기 기준일 등)는
// 이 함수들을 직접 부르므로 테스트에서 spyOn(service, 'formatKoreaDateTime') 등으로 가로챌 수 없다.
// 그 경로의 날짜·시각은 jest 가짜 시계나 인자(referenceDate 등)로 고정한다.

// Asia/Seoul 기준 `YYYY-MM-DD`.
export const formatKoreaDate = (date = new Date()): string => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );

  return `${values.year}-${values.month}-${values.day}`;
};

// Asia/Seoul 기준 `YYYY-MM-DDTHH:mm:ss+09:00`.
export const formatKoreaDateTime = (date = new Date()): string => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );

  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}+09:00`;
};

// `YYYY-MM-DD` 날짜 문자열에 날 수를 더한다(UTC 자정 기준으로 계산해 서버 타임존과 관계없음).
export const addDateOnlyDays = (date: string, amount: number): string => {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + amount);
  return parsed.toISOString().slice(0, 10);
};
