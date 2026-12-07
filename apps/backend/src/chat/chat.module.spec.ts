import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ChatModule } from './chat.module';
import { ChatService } from './chat.service';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatImageUploader } from './chat-image-uploader';
import { ChatUserRecordReader } from './chat-user-record-reader';
import { ChatConversationMemory } from './chat-conversation-memory';
import { ChatMealRecorder } from './chat-meal-recorder';
import { ChatRecommendationCandidateFinder } from './chat-recommendation-candidate-finder';
import { ChatGenericMenuMatcher } from './chat-generic-menu-matcher';
import { ChatImageAnalyzer } from './chat-image-analyzer';
import { ChatManagementContextBuilder } from './chat-management-context-builder';
import { ChatRecommendationPresenter } from './chat-recommendation-presenter';
import { ChatMealFeedbackBuilder } from './chat-meal-feedback-builder';
import { ChatRestaurantMenuRanker } from './chat-restaurant-menu-ranker';
import { MenstrualCycleEntity } from '../menstrual/entity/menstrual-cycle.entity';
import { ChatController } from './chat.controller';
import { FoodImageMenuCatalog } from '../food-image/food-image-menu-catalog';
import { FoodImageMenuMatcher } from '../food-image/food-image-menu-matcher';
import { MenuVectorService } from '../vector/menu-vector.service';
import { MenuEntity } from '../home/entity/menu.entity';
import { MenuSetEntity } from '../home/entity/menu-set.entity';
import { MealMenuEntity } from '../home/entity/meal-menu.entity';
import { ChatHistoryEntity } from './entity/chat-history.entity';
import { ChatConversationSessionEntity } from './entity/chat-conversation-session.entity';
import { ChatUserMemoryEntity } from './entity/chat-user-memory.entity';
import { GeminiClient } from '../gemini/gemini-client';
import { FakeGeminiClient } from '../gemini/fake-gemini.client';
import { FileStorage } from '../storage/file-storage';
import { FakeFileStorage } from '../storage/fake-file-storage';
import { UserInfoEntity } from '../auth/entity/user/userInfo.entity';
import { MealEntity } from '../home/entity/meal.entity';
import { WorkoutRecordEntity } from '../home/entity/workout-record.entity';
import { WeightStepsEntity } from '../home/entity/weight-steps.entity';
import { WaterIntakeEntity } from '../home/entity/water-intake.entity';

// ChatService에서 떼어 낸 provider가 ChatModule providers에 등록돼 ChatService에 주입되는지 검사한다(#42, #48, #49, #50, #59, #60, #61).
// DB 연결은 만들지 않는다: 모듈 밖에서 오는 의존(TypeORM DataSource 등)은 useMocker로 빈 값을 넣는다.
// 그래서 provider를 ChatModule에 등록하지 않으면 그 자리에 빈 값이 들어가 아래 instanceof 검사가 실패한다.
describe('ChatModule', () => {
  const compileChatModule = async () => {
    const gemini = new FakeGeminiClient();
    const fileStorage = new FakeFileStorage();
    const moduleRef = await Test.createTestingModule({ imports: [ChatModule] })
      .useMocker((token) =>
        token === DataSource
          ? {
              // 저장소마다 어느 엔티티로 만들었는지 표식을 남긴다(forFeature 누락을 잡기 위해).
              getRepository: (entity: unknown) => ({ entity }),
              options: {},
              entityMetadatas: [],
            }
          : {},
      )
      .overrideProvider(GeminiClient)
      .useValue(gemini)
      .overrideProvider(FileStorage)
      .useValue(fileStorage)
      .compile();

    return { moduleRef, gemini, fileStorage };
  };

  it('injects ChatGeminiCaller backed by the GeminiClient token into ChatService', async () => {
    const { moduleRef, gemini } = await compileChatModule();

    const service = moduleRef.get(ChatService) as any;
    const caller = moduleRef.get(ChatGeminiCaller) as any;

    expect(caller).toBeInstanceOf(ChatGeminiCaller);
    expect(service.chatGeminiCaller).toBe(caller);
    expect(caller.geminiClient).toBe(gemini);
  });

  it('injects ChatImageUploader backed by the FileStorage token into ChatService', async () => {
    const { moduleRef, fileStorage } = await compileChatModule();

    const service = moduleRef.get(ChatService) as any;
    const uploader = moduleRef.get(ChatImageUploader) as any;

    expect(uploader).toBeInstanceOf(ChatImageUploader);
    expect(service.chatImageUploader).toBe(uploader);
    expect(uploader.fileStorage).toBe(fileStorage);
  });

  it('injects ChatUserRecordReader with its record repositories into ChatService', async () => {
    const { moduleRef } = await compileChatModule();

    const service = moduleRef.get(ChatService) as any;
    const reader = moduleRef.get(ChatUserRecordReader) as any;

    expect(reader).toBeInstanceOf(ChatUserRecordReader);
    expect(service.chatUserRecordReader).toBe(reader);
    // ChatModule의 TypeOrmModule.forFeature에서 엔티티가 빠지면 그 자리는 useMocker의 {}가 되어 entity가 없다.
    expect(reader.userInfoRepository.entity).toBe(UserInfoEntity);
    expect(reader.mealRepository.entity).toBe(MealEntity);
    expect(reader.workoutRecordRepository.entity).toBe(WorkoutRecordEntity);
    expect(reader.weightStepsRepository.entity).toBe(WeightStepsEntity);
    expect(reader.waterIntakeRepository.entity).toBe(WaterIntakeEntity);
  });

  it('injects ChatConversationMemory with its repositories and the shared providers into ChatService', async () => {
    const { moduleRef } = await compileChatModule();

    const service = moduleRef.get(ChatService) as any;
    const memory = moduleRef.get(ChatConversationMemory) as any;

    expect(memory).toBeInstanceOf(ChatConversationMemory);
    expect(service.chatConversationMemory).toBe(memory);
    expect(memory.chatHistoryRepository.entity).toBe(ChatHistoryEntity);
    expect(memory.conversationSessionRepository.entity).toBe(
      ChatConversationSessionEntity,
    );
    expect(memory.chatUserMemoryRepository.entity).toBe(ChatUserMemoryEntity);
    // 세션 요약·조회는 ChatService와 같은 싱글턴 provider를 쓴다.
    expect(memory.chatGeminiCaller).toBe(moduleRef.get(ChatGeminiCaller));
    expect(memory.chatUserRecordReader).toBe(
      moduleRef.get(ChatUserRecordReader),
    );
  });

  it('injects ChatMealRecorder with its repositories and the matcher into ChatController', async () => {
    const { moduleRef } = await compileChatModule();

    const service = moduleRef.get(ChatService) as any;
    const controller = moduleRef.get(ChatController) as any;
    const recorder = moduleRef.get(ChatMealRecorder) as any;

    expect(recorder).toBeInstanceOf(ChatMealRecorder);
    // 컨트롤러 진입점(식사 기록·메뉴 검색·식사 기록 파싱)이 이 싱글턴을 쓴다(#50 결정). ChatService는 parse를 옮긴
    // #59부터 이 provider를 주입받지 않는다.
    expect(controller.chatMealRecorder).toBe(recorder);
    expect(service.chatMealRecorder).toBeUndefined();
    expect(recorder.menuRepository.entity).toBe(MenuEntity);
    expect(recorder.menuSetRepository.entity).toBe(MenuSetEntity);
    expect(recorder.mealMenuRepository.entity).toBe(MealMenuEntity);
    expect(recorder.chatHistoryRepository.entity).toBe(ChatHistoryEntity);
    expect(recorder.chatGeminiCaller).toBe(moduleRef.get(ChatGeminiCaller));
    // parseMealRecordFromChatText가 부르는 매칭·기록 저장 provider(#50 결정 1, #59).
    expect(recorder.chatConversationMemory).toBe(
      moduleRef.get(ChatConversationMemory),
    );
    expect(recorder.chatGenericMenuMatcher).toBe(
      moduleRef.get(ChatGenericMenuMatcher),
    );
  });

  it('injects ChatRecommendationCandidateFinder and ChatGenericMenuMatcher (11 → 03) into ChatService', async () => {
    const { moduleRef } = await compileChatModule();

    const service = moduleRef.get(ChatService) as any;
    const finder = moduleRef.get(ChatRecommendationCandidateFinder) as any;
    const matcher = moduleRef.get(ChatGenericMenuMatcher) as any;

    expect(finder).toBeInstanceOf(ChatRecommendationCandidateFinder);
    expect(matcher).toBeInstanceOf(ChatGenericMenuMatcher);
    expect(service.chatRecommendationCandidateFinder).toBe(finder);
    expect(service.chatGenericMenuMatcher).toBe(matcher);
    expect(finder.menuRepository.entity).toBe(MenuEntity);
    expect(matcher.menuRepository.entity).toBe(MenuEntity);
    // 11은 03을 부른다(#59 결정). ChatService와 같은 싱글턴을 받는다.
    expect(matcher.chatRecommendationCandidateFinder).toBe(finder);
    expect(matcher.chatGeminiCaller).toBe(moduleRef.get(ChatGeminiCaller));
    expect(matcher.chatConversationMemory).toBe(
      moduleRef.get(ChatConversationMemory),
    );
    // 로컬 매칭(#52)이 쓰는 공용 메뉴 캐시와 벡터 검색은 ChatService·음식 사진 경로와 같은 인스턴스다.
    expect(matcher.foodImageMenuCatalog).toBe(
      moduleRef.get(FoodImageMenuCatalog),
    );
    expect(matcher.foodImageMenuCatalog).toBe(service.foodImageMenuCatalog);
    expect(matcher.menuVectorService).toBe(moduleRef.get(MenuVectorService));
    expect(finder.menuVectorService).toBe(matcher.menuVectorService);
  });

  it('injects ChatImageAnalyzer into ChatService and ChatController', async () => {
    const { moduleRef } = await compileChatModule();

    const service = moduleRef.get(ChatService) as any;
    const controller = moduleRef.get(ChatController) as any;
    const analyzer = moduleRef.get(ChatImageAnalyzer) as any;

    expect(analyzer).toBeInstanceOf(ChatImageAnalyzer);
    // 이미지 흐름 진입 메서드(ChatService에 남음)와 영양성분표 메뉴 등록 라우트(컨트롤러)가 같은 싱글턴을 쓴다(#60 결정).
    expect(service.chatImageAnalyzer).toBe(analyzer);
    expect(controller.chatImageAnalyzer).toBe(analyzer);
    // 음식 사진 매칭은 이 provider로 옮겨 ChatService는 FoodImageMenuMatcher를 주입받지 않는다.
    expect(service.foodImageMenuMatcher).toBeUndefined();
    expect(analyzer.foodImageMenuMatcher).toBe(
      moduleRef.get(FoodImageMenuMatcher),
    );
    expect(analyzer.chatHistoryRepository.entity).toBe(ChatHistoryEntity);
    expect(analyzer.menuRepository.entity).toBe(MenuEntity);
    expect(analyzer.chatGeminiCaller).toBe(moduleRef.get(ChatGeminiCaller));
    expect(analyzer.chatConversationMemory).toBe(
      moduleRef.get(ChatConversationMemory),
    );
    // 메뉴판 후보 생성이 부르는 일반 메뉴 후보 정규화(묶음 11)도 같은 싱글턴이다.
    expect(analyzer.chatGenericMenuMatcher).toBe(
      moduleRef.get(ChatGenericMenuMatcher),
    );
  });

  it('injects ChatManagementContextBuilder with the menstrual cycle repository into ChatService', async () => {
    const { moduleRef } = await compileChatModule();

    const service = moduleRef.get(ChatService) as any;
    const builder = moduleRef.get(ChatManagementContextBuilder) as any;

    expect(builder).toBeInstanceOf(ChatManagementContextBuilder);
    // 개인화 관리·30일 패턴 분석 진입(ChatService에 남음)과 채팅 추천의 생리주기 문맥이 같은 싱글턴을 쓴다(#60 결정).
    expect(service.chatManagementContextBuilder).toBe(builder);
    // 생리 기록 저장소는 이 provider로 옮겨 ChatService는 주입받지 않는다.
    expect(service.menstrualCycleRepository).toBeUndefined();
    expect(builder.menstrualCycleRepository.entity).toBe(MenstrualCycleEntity);
    expect(builder.chatHistoryRepository.entity).toBe(ChatHistoryEntity);
    // 30일 패턴의 걸음 소모 칼로리 추정은 ChatService와 같은 기록 조회 provider를 쓴다.
    expect(builder.chatUserRecordReader).toBe(
      moduleRef.get(ChatUserRecordReader),
    );
    expect(builder.chatUserRecordReader).toBe(service.chatUserRecordReader);
  });

  it('injects ChatRecommendationPresenter (05 → 03) into ChatService', async () => {
    const { moduleRef } = await compileChatModule();

    const service = moduleRef.get(ChatService) as any;
    const presenter = moduleRef.get(ChatRecommendationPresenter) as any;

    expect(presenter).toBeInstanceOf(ChatRecommendationPresenter);
    // 01 recommendWithPreparedContext(ChatService)와 07 buildFeedbackChatResponse(#67부터 ChatMealFeedbackBuilder)가 같은 싱글턴을 쓴다(#61 결정).
    expect(service.chatRecommendationPresenter).toBe(presenter);
    // Gemini 재정렬 설정(묶음 03)과 Gemini 호출은 ChatService와 같은 인스턴스다.
    expect(presenter.chatRecommendationCandidateFinder).toBe(
      moduleRef.get(ChatRecommendationCandidateFinder),
    );
    expect(presenter.chatRecommendationCandidateFinder).toBe(
      service.chatRecommendationCandidateFinder,
    );
    expect(presenter.chatGeminiCaller).toBe(moduleRef.get(ChatGeminiCaller));
  });

  it('injects ChatMealFeedbackBuilder (07) into ChatService', async () => {
    const { moduleRef } = await compileChatModule();

    const service = moduleRef.get(ChatService) as any;
    const builder = moduleRef.get(ChatMealFeedbackBuilder) as any;

    expect(builder).toBeInstanceOf(ChatMealFeedbackBuilder);
    // 진입·조립(mealFeedback·feedback·09 feedbackFromFoodImage)은 ChatService에 남아 이 필드로 부른다(#67 결정).
    expect(service.chatMealFeedbackBuilder).toBe(builder);
    expect(builder.chatHistoryRepository.entity).toBe(ChatHistoryEntity);
    // 아래층 provider는 ChatService와 같은 싱글턴이다.
    expect(builder.chatGeminiCaller).toBe(service.chatGeminiCaller);
    expect(builder.chatUserRecordReader).toBe(service.chatUserRecordReader);
    expect(builder.chatConversationMemory).toBe(service.chatConversationMemory);
    expect(builder.chatGenericMenuMatcher).toBe(service.chatGenericMenuMatcher);
    expect(builder.chatRecommendationPresenter).toBe(
      moduleRef.get(ChatRecommendationPresenter),
    );
  });

  it('provides ChatRestaurantMenuRanker (06) with the chat user memory repository', async () => {
    const { moduleRef } = await compileChatModule();

    const service = moduleRef.get(ChatService) as any;
    const ranker = moduleRef.get(ChatRestaurantMenuRanker) as any;

    expect(ranker).toBeInstanceOf(ChatRestaurantMenuRanker);
    // 호출자는 RestaurantService뿐이라 ChatService는 이 provider와 장기 기억 저장소를 주입받지 않는다(#68).
    expect(service.chatRestaurantMenuRanker).toBeUndefined();
    expect(service.chatUserMemoryRepository).toBeUndefined();
    expect(ranker.chatUserMemoryRepository.entity).toBe(ChatUserMemoryEntity);
    // 아래층 provider는 ChatService와 같은 싱글턴이다.
    expect(ranker.chatGeminiCaller).toBe(service.chatGeminiCaller);
    expect(ranker.chatUserRecordReader).toBe(service.chatUserRecordReader);
    expect(ranker.chatConversationMemory).toBe(service.chatConversationMemory);
  });
});
