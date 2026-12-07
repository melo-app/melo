// 타임존 묶음(분리 지도 #23의 17) 가운데 서버 로컬 시각(Date#setHours·getHours)을 쓰는 함수.
// ChatService와 ChatMealFeedbackBuilder가 함께 써서 #49 결정 방식(#67 결정)으로 본문을 바꾸지 않고(들여쓰기만 다름)
// ChatService에서 옮겼다. ChatService에는 기존 this.X 호출부를 위한 한 줄 위임이 남아 있다.
// KST(Asia/Seoul)가 아니라 서버 타임존을 따르므로 chat-korea-date.util과 나눴다.
// 타임존 코드라 요청 없이 고치지 않는다(apps/backend/CLAUDE.md).
// provider(ChatMealFeedbackBuilder)는 이 함수들을 직접 부르므로 테스트에서 spyOn(service, 'inferMealTimeFromClock')으로
// 가로챌 수 없다. 그 경로의 시각은 jest 가짜 시계로 고정한다.

// 서버 로컬 날짜의 자정.
export const resolveTargetDate = (): Date => {
  const baseDate = new Date();
  const startOfDay = new Date(baseDate);
  startOfDay.setHours(0, 0, 0, 0);
  return startOfDay;
};

// 서버 로컬 시각 → 끼니(0 아침, 1 점심, 2 저녁, 3 간식, 4 야식).
export const inferMealTimeFromClock = (now: Date): number => {
  // 자연어에 시간대가 없으면 현재 시각으로 끼니를 추정합니다.
  const hour = now.getHours();
  if (hour < 10) {
    return 0;
  }
  if (hour < 15) {
    return 1;
  }
  if (hour < 20) {
    return 2;
  }
  if (hour < 23) {
    return 3;
  }
  return 4;
};
