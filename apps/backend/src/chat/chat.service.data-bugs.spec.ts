import { ChatImageAnalyzer } from './chat-image-analyzer';

// 열린 대화 세션을 IS NULL로 찾는 테스트는 chat-conversation-memory.spec.ts로 옮겼다(#49).
// asNutritionUnit(영양성분표 단위 판정)은 #60에서 이미지 흐름 단계 provider(ChatImageAnalyzer)로 옮겼다.
describe('ChatService data bug fixes', () => {
  it('recognizes a gram unit written right after the number', () => {
    const service = Object.create(ChatImageAnalyzer.prototype) as any;

    expect(service.asNutritionUnit('100g')).toBe(0);
    expect(service.asNutritionUnit(null, '1회 제공량 30 g')).toBe(0);
    expect(service.asNutritionUnit('500ml')).toBe(1);
    expect(() => service.asNutritionUnit('2kg')).toThrow();
  });
});
