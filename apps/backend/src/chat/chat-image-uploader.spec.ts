import { ChatImageUploader } from './chat-image-uploader';
import { FakeFileStorage } from '../storage/fake-file-storage';
import { runWithRequestAbortSignal } from '../utils/request-abort.util';

// 앞의 3건은 chat-external-clients.spec.ts의 "ChatService with FileStorage" 테스트를 provider로 옮긴 것이다(#48). 입력·기대값은 그대로다.
// 마지막 'skips the failed image upload when the request was cancelled'는 이번에 새로 더했다.
const user = { id: 7 } as any;
const file = { buffer: Buffer.from('image'), mimetype: 'image/jpeg' } as any;

function createUploader() {
  const fileStorage = new FakeFileStorage();
  const uploader = new ChatImageUploader(fileStorage);
  return { uploader, fileStorage };
}

describe('ChatImageUploader with FileStorage', () => {
  it('uploads chat images under the image type prefix with the request abort signal', async () => {
    const { uploader, fileStorage } = createUploader();
    const controller = new AbortController();

    const url = await runWithRequestAbortSignal(controller.signal, () =>
      uploader.uploadChatImage(user, file, 'menu-board'),
    );

    expect(fileStorage.uploads[0].key).toMatch(
      /^chat-images\/menu-board\/7\/\d{8}\/[0-9a-z]+\.jpg$/,
    );
    expect(fileStorage.uploads[0].abortSignal).toBe(controller.signal);
    expect(url).toBe(
      `https://fake-bucket.s3.test.amazonaws.com/${fileStorage.uploads[0].key}`,
    );
  });

  it('keeps going when uploading a failed image also fails', async () => {
    const { uploader, fileStorage } = createUploader();
    fileStorage.failNextUploadWith(new Error('s3 down'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(
      uploader.uploadFailedChatImageIfPossible(
        user,
        file,
        'food-image-feedback',
        new Error('gemini failed'),
      ),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(
      '[CHAT] failed chat image upload failed',
      expect.objectContaining({ uploadErrorMessage: 's3 down' }),
    );
    warn.mockRestore();
  });

  it('uploads failed images without the request abort signal', async () => {
    const { uploader, fileStorage } = createUploader();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await uploader.uploadFailedChatImageIfPossible(
      user,
      file,
      'nutrition-label-feedback',
      new Error('gemini failed'),
    );

    expect(fileStorage.uploads[0].key).toMatch(
      /^chat-images\/failed\/nutrition-label-feedback\/7\/\d{8}\//,
    );
    expect(fileStorage.uploads[0].abortSignal).toBeUndefined();
    warn.mockRestore();
  });

  it('skips the failed image upload when the request was cancelled', async () => {
    const { uploader, fileStorage } = createUploader();
    const cancellation = Object.assign(new Error('aborted'), {
      name: 'AbortError',
    });

    await uploader.uploadFailedChatImageIfPossible(
      user,
      file,
      'food-image-feedback',
      cancellation,
    );

    expect(fileStorage.uploads).toHaveLength(0);
  });
});
