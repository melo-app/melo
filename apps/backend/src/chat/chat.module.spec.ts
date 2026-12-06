import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ChatModule } from './chat.module';
import { ChatService } from './chat.service';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatImageUploader } from './chat-image-uploader';
import { ChatUserRecordReader } from './chat-user-record-reader';
import { GeminiClient } from '../gemini/gemini-client';
import { FakeGeminiClient } from '../gemini/fake-gemini.client';
import { FileStorage } from '../storage/file-storage';
import { FakeFileStorage } from '../storage/fake-file-storage';

// ChatService에서 떼어 낸 provider가 ChatModule providers에 등록돼 ChatService에 주입되는지 검사한다(#42, #48).
// DB 연결은 만들지 않는다: 모듈 밖에서 오는 의존(TypeORM DataSource 등)은 useMocker로 빈 값을 넣는다.
// 그래서 provider를 ChatModule에 등록하지 않으면 그 자리에 빈 값이 들어가 아래 instanceof 검사가 실패한다.
describe('ChatModule', () => {
  const compileChatModule = async () => {
    const gemini = new FakeGeminiClient();
    const fileStorage = new FakeFileStorage();
    const moduleRef = await Test.createTestingModule({ imports: [ChatModule] })
      .useMocker((token) =>
        token === DataSource
          ? { getRepository: () => ({}), options: {}, entityMetadatas: [] }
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
    for (const repository of [
      'userInfoRepository',
      'mealRepository',
      'workoutRecordRepository',
      'weightStepsRepository',
      'waterIntakeRepository',
    ]) {
      expect(reader[repository]).toBeDefined();
    }
  });
});
