import { ChatService } from './chat.service';

// 열린 대화 세션을 IS NULL로 찾는 테스트는 chat-conversation-memory.spec.ts로 옮겼다(#49).
describe('ChatService data bug fixes', () => {
  it('recognizes a gram unit written right after the number', () => {
    const service = Object.create(ChatService.prototype) as any;

    expect(service.asNutritionUnit('100g')).toBe(0);
    expect(service.asNutritionUnit(null, '1회 제공량 30 g')).toBe(0);
    expect(service.asNutritionUnit('500ml')).toBe(1);
    expect(() => service.asNutritionUnit('2kg')).toThrow();
  });
});
