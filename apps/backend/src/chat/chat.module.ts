import { TypeOrmModule } from '@nestjs/typeorm';
import { PassportModule } from '@nestjs/passport';
import { JwtModule } from '@nestjs/jwt';
import * as dotenv from 'dotenv';
import { Module } from '@nestjs/common';
import { MealEntity } from '../home/entity/meal.entity';
import { MealMenuEntity } from '../home/entity/meal-menu.entity';
import { MenuEntity } from '../home/entity/menu.entity';
import { UserEntity } from '../auth/entity/user/user.entity';
import { UserInfoEntity } from '../auth/entity/user/userInfo.entity';
import { JwtStrategy } from '../auth/jwt.startegy';
import { ChatController } from './chat.controller';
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
import { ChatHistoryEntity } from './entity/chat-history.entity';
import { ChatConversationSessionEntity } from './entity/chat-conversation-session.entity';
import { ChatUserMemoryEntity } from './entity/chat-user-memory.entity';
import { VectorModule } from '../vector/vector.module';
import { GeminiModule } from '../gemini/gemini.module';
import { StorageModule } from '../storage/storage.module';
import { FoodImageModule } from '../food-image/food-image.module';
import { MenuSetEntity } from '../home/entity/menu-set.entity';
import { WorkoutRecordEntity } from '../home/entity/workout-record.entity';
import { WeightStepsEntity } from '../home/entity/weight-steps.entity';
import { MenstrualCycleEntity } from '../menstrual/entity/menstrual-cycle.entity';
import { WaterIntakeEntity } from '../home/entity/water-intake.entity';

// .env 파일 로드
dotenv.config();

@Module({
  imports: [
    TypeOrmModule.forFeature([
      UserEntity,
      UserInfoEntity,
      MealEntity,
      MealMenuEntity,
      MenuEntity,
      MenuSetEntity,
      ChatHistoryEntity,
      ChatConversationSessionEntity,
      ChatUserMemoryEntity,
      WorkoutRecordEntity,
      WeightStepsEntity,
      WaterIntakeEntity,
      MenstrualCycleEntity,
    ]),
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule,
    VectorModule,
    GeminiModule,
    StorageModule,
    FoodImageModule,
  ],
  controllers: [ChatController],
  providers: [
    ChatService,
    ChatGeminiCaller,
    ChatUserRecordReader,
    ChatImageUploader,
    ChatConversationMemory,
    ChatMealRecorder,
    ChatRecommendationCandidateFinder,
    ChatGenericMenuMatcher,
    ChatImageAnalyzer,
    ChatManagementContextBuilder,
    ChatRecommendationPresenter,
    ChatMealFeedbackBuilder,
    ChatRestaurantMenuRanker,
    JwtStrategy,
  ],
  // RestaurantModule이 식당 메뉴 추천 순위를 쓰려고 ChatRestaurantMenuRanker를 가져간다(#68).
  exports: [ChatService, ChatRestaurantMenuRanker, JwtModule, PassportModule],
})
export class ChatModule {}
