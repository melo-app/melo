// 자연어 식사 기록(분리 지도 #23의 13, ChatMealRecorder)과 일반 메뉴 후보 매칭(11, ChatGenericMenuMatcher)이 함께 쓰는
// 메뉴명 정규화·SQL 식 함수. #50 결정으로 본문을 바꾸지 않고(들여쓰기만 다름) ChatService에서 옮겼다.
// 묶음 11이 provider가 된 #59에서 ChatService의 한 줄 위임을 지웠고, 두 provider가 바로 import한다.

// 메뉴명 컬럼을 normalizeMenuMatchText와 비슷하게 정규화하는 SQL 식(공용 메뉴 출처 접두어·계란/달걀·후라이/프라이·공백 제거).
// PostgreSQL에는 이 식에 인덱스(IDX_menu_normalized_name_*)가 있다. 식을 바꾸면 인덱스가 쓰이지 않으므로
// src/migrations-postgres에 새 마이그레이션을 만들어 인덱스도 바꾼다(#98).
export const buildNormalizedMenuNameSqlExpression = (alias: string): string => {
  return [
    `REPLACE(LOWER(${alias}.name), '(식약처_음식)', '')`,
    "REPLACE(%s, '(식약처_가공)', '')",
    "REPLACE(%s, '계란', '달걀')",
    "REPLACE(%s, '후라이', '프라이')",
    "REPLACE(%s, ' ', '')",
    "REPLACE(%s, '\t', '')",
    "REPLACE(%s, '\n', '')",
  ].reduce((expression, template) => template.replace('%s', expression));
};

// Gemini가 돌려준 메뉴 후보명의 공백을 정리하고 "밥 반공기"류를 "밥"으로 바꾼다.
export const normalizeGenericMenuCandidateName = (
  name: string | null,
): string | null => {
  if (!name) {
    return null;
  }

  const normalized = name.replace(/\s+/g, ' ').trim();
  const compact = normalized.replace(/\s+/g, '');

  if (
    /^(?:밥|쌀밥|공기밥)(?:반공기|한공기|[0-9.]+공기|조금|약간|소량|반)?$/.test(
      compact,
    ) ||
    /^(?:반공기|한공기|[0-9.]+공기)(?:밥|쌀밥|공기밥)$/.test(compact)
  ) {
    return '밥';
  }

  return normalized;
};

export const isValidGenericMenuCandidateName = (name: string): boolean => {
  return name.trim().length > 0;
};
