import { ServiceUnavailableException } from '@nestjs/common';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { FakeGeminiClient } from '../gemini/fake-gemini.client';

const file = { buffer: Buffer.from('image'), mimetype: 'image/jpeg' } as any;

// #42 전에는 chat-external-clients.spec.ts에서 ChatService 메서드로 검사하던 테스트(입력·기대값 그대로)와
// 이번에 옮긴 시간 로그를 검사한다.
function createCaller() {
  const gemini = new FakeGeminiClient();
  return { caller: new ChatGeminiCaller(gemini), gemini };
}

describe('ChatGeminiCaller', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('sends JSON prompts to the text model group with the caller options', async () => {
    const { caller, gemini } = createCaller();
    gemini.respondJson({ ok: true });

    await expect(
      caller.callGeminiJson('prompt', {
        context: 'meal-parse',
        timeoutMs: 7000,
        systemInstruction: 'system',
      }),
    ).resolves.toEqual({ ok: true });

    expect(gemini.requests[0]).toEqual(
      expect.objectContaining({
        modelGroup: 'text',
        systemInstruction: 'system',
        contents: [{ role: 'user', parts: [{ text: 'prompt' }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
        timeoutMs: 7000,
        unavailableMessage: 'Gemini recommendation pipeline is unavailable',
      }),
    );
  });

  it('logs failed attempts with the existing chat context labels', async () => {
    const { caller, gemini } = createCaller();
    gemini.respondJson({});
    await caller.callGeminiJson('prompt', { context: 'meal-parse' });
    const { onAttemptError } = gemini.requests[0];

    onAttemptError?.({ response: { status: 429 } }, { index: 0, model: 'a' });
    onAttemptError?.({ code: 'ECONNABORTED' }, { index: 1, model: 'b' });

    expect(consoleError.mock.calls.map(([, log]) => log.context)).toEqual([
      'meal-parse',
      'meal-parse-fallback:b',
    ]);
    expect(consoleError.mock.calls[1][1].networkCode).toBe('ECONNABORTED');
  });

  it('does not log request cancellation', () => {
    const { caller } = createCaller();

    caller.logGeminiError(
      'meal-parse',
      Object.assign(new Error('canceled'), { name: 'CanceledError' }),
    );

    expect(consoleError).not.toHaveBeenCalled();
  });

  it('sends images with the chat system instruction to the image model group', async () => {
    const { caller, gemini } = createCaller();
    gemini.respondJson({ foods: [] });

    await caller.callGeminiJsonWithImage('prompt', file);

    const request = gemini.requests[0];
    expect(request.modelGroup).toBe('image');
    expect(request.systemInstruction).toEqual(expect.any(String));
    expect(request.timeoutMs).toBe(30000);
    expect(request.contents[0].parts[1]).toEqual({
      inline_data: { mime_type: 'image/jpeg', data: 'aW1hZ2U=' },
    });
  });

  it('propagates the unavailable error when every Gemini model fails', async () => {
    const { caller, gemini } = createCaller();
    gemini.failUnavailable();

    await expect(caller.callGeminiJson('prompt')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  describe('createChatTimingLogger', () => {
    const saved = process.env.CHAT_TIMING_LOG_ENABLED;
    let consoleLog: jest.SpyInstance;

    beforeEach(() => {
      consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleLog.mockRestore();
      if (saved === undefined) {
        delete process.env.CHAT_TIMING_LOG_ENABLED;
      } else {
        process.env.CHAT_TIMING_LOG_ENABLED = saved;
      }
    });

    it('logs nothing unless CHAT_TIMING_LOG_ENABLED is set', () => {
      delete process.env.CHAT_TIMING_LOG_ENABLED;
      const timing = createCaller().caller.createChatTimingLogger('recommend');

      timing.mark('loaded');
      timing.end();

      expect(consoleLog).not.toHaveBeenCalled();
    });

    it('logs each stage with the flow, base fields and extra fields', () => {
      process.env.CHAT_TIMING_LOG_ENABLED = 'TRUE';
      const timing = createCaller().caller.createChatTimingLogger('recommend', {
        userId: 7,
      });

      timing.mark('loaded', { count: 2 });
      timing.end({ ok: true });

      expect(consoleLog.mock.calls.map(([tag, log]) => [tag, log])).toEqual([
        [
          '[CHAT_TIMING]',
          expect.objectContaining({
            flow: 'recommend',
            stage: 'loaded',
            userId: 7,
            count: 2,
          }),
        ],
        [
          '[CHAT_TIMING]',
          expect.objectContaining({
            flow: 'recommend',
            stage: 'completed',
            userId: 7,
            ok: true,
          }),
        ],
      ]);
    });
  });
});
