import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { RestaurantModule } from './restaurant.module';
import { RestaurantService } from './restaurant.service';
import { ChatRestaurantMenuRanker } from '../chat/chat-restaurant-menu-ranker';
import { GeminiClient } from '../gemini/gemini-client';
import { FakeGeminiClient } from '../gemini/fake-gemini.client';
import { FileStorage } from '../storage/file-storage';
import { FakeFileStorage } from '../storage/fake-file-storage';

// RestaurantService가 ChatModule이 export한 ChatRestaurantMenuRanker를 주입받는지 검사한다(#68).
// ChatModule exports에서 빠지면 Nest가 RestaurantService를 만들지 못해(앱 부팅 실패) 이 테스트가 실패한다.
// DB 연결은 만들지 않는다(chat.module.spec.ts와 같은 방식).
describe('RestaurantModule', () => {
  it('injects ChatRestaurantMenuRanker from ChatModule into RestaurantService', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [RestaurantModule],
    })
      .useMocker((token) =>
        token === DataSource
          ? {
              getRepository: (entity: unknown) => ({ entity }),
              options: {},
              entityMetadatas: [],
            }
          : {},
      )
      .overrideProvider(GeminiClient)
      .useValue(new FakeGeminiClient())
      .overrideProvider(FileStorage)
      .useValue(new FakeFileStorage())
      .compile();

    const service = moduleRef.get(RestaurantService) as any;
    const ranker = moduleRef.get(ChatRestaurantMenuRanker);

    expect(ranker).toBeInstanceOf(ChatRestaurantMenuRanker);
    expect(service.chatRestaurantMenuRanker).toBe(ranker);
    expect(service.chatService).toBeUndefined();
  });
});
