import { Injectable } from '@nestjs/common';
import { UserEntity } from '../auth/entity/user/user.entity';
import { FileStorage } from '../storage/file-storage';
import { buildDatedImageKey } from '../storage/image-key.util';
import {
  getRequestAbortSignal,
  isRequestCancellationError,
  throwIfRequestAborted,
} from '../utils/request-abort.util';

// 채팅 이미지(메뉴판·음식 사진·영양성분표) 업로드. 분리 지도(#23)의 "19 채팅 이미지 업로드" 묶음(#48에서 ChatService에서 옮김).
// 저장소는 FileStorage(DI 토큰) 뒤에 있다(S3FileStorage / FakeFileStorage).
// 분석에 실패한 이미지는 원인 확인용으로 failed/ 아래에 따로 올리고, 그 업로드가 실패해도 요청을 막지 않는다.

@Injectable()
export class ChatImageUploader {
  constructor(private readonly fileStorage: FileStorage) {}

  async uploadChatImage(
    user: UserEntity,
    file: Express.Multer.File,
    imageType:
      | 'menu-board'
      | 'food-image-feedback'
      | 'nutrition-label-feedback',
  ): Promise<string> {
    throwIfRequestAborted();
    const imageUrl = await this.fileStorage.upload({
      key: buildDatedImageKey(
        `chat-images/${imageType}/${user.id}`,
        file.mimetype,
      ),
      body: file.buffer,
      contentType: file.mimetype,
      abortSignal: getRequestAbortSignal(),
    });

    throwIfRequestAborted();

    return imageUrl;
  }

  async uploadFailedChatImageIfPossible(
    user: UserEntity,
    file: Express.Multer.File,
    imageType: 'food-image-feedback' | 'nutrition-label-feedback',
    error: unknown,
  ): Promise<void> {
    if (isRequestCancellationError(error)) {
      return;
    }

    try {
      const imageUrl = await this.uploadFailedChatImage(user, file, imageType);

      console.warn('[CHAT] failed chat image uploaded', {
        userId: user.id,
        imageType,
        imageUrl,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    } catch (uploadError) {
      console.warn('[CHAT] failed chat image upload failed', {
        userId: user.id,
        imageType,
        originalErrorMessage:
          error instanceof Error ? error.message : String(error),
        uploadErrorMessage:
          uploadError instanceof Error
            ? uploadError.message
            : String(uploadError),
      });
    }
  }

  private async uploadFailedChatImage(
    user: UserEntity,
    file: Express.Multer.File,
    imageType: 'food-image-feedback' | 'nutrition-label-feedback',
  ): Promise<string> {
    return await this.fileStorage.upload({
      key: buildDatedImageKey(
        `chat-images/failed/${imageType}/${user.id}`,
        file.mimetype,
      ),
      body: file.buffer,
      contentType: file.mimetype,
    });
  }
}
