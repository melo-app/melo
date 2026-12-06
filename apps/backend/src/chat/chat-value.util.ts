// ChatService 여러 묶음이 함께 쓰는 값 정규화 순수 함수.
// 분리 지도(#23)의 "20 값 정규화 공용" 묶음이 이 파일로 모인다.

// Gemini 응답 등에서 받은 값을 숫자로 읽는다. 숫자 문자열은 쉼표를 빼고 첫 숫자만 쓴다
// (예: '1,234.5 kcal' → 1234.5). 빈 값·숫자가 없는 문자열·NaN·Infinity는 null.
export const asNullableNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/)?.[0])
        : NaN;

  return Number.isFinite(parsed) ? parsed : null;
};
