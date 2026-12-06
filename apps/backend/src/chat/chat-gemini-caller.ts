import { Injectable } from '@nestjs/common';
import { GeminiClient } from '../gemini/gemini-client';
import { isRequestCancellationError } from '../utils/request-abort.util';
import {
  CHAT_RESPONSE_SYSTEM_INSTRUCTION,
  ChatTextPrompt,
} from './chat-text-prompt.util';

// 채팅 기능의 Gemini 호출부. 분리 지도(#23)의 "18 Gemini 호출" 묶음(#42에서 ChatService에서 옮김).
// 프롬프트·생성 설정만 정해 GeminiClient(DI 토큰)에 넘기고, 모델 fallback·요청 취소는 GeminiClient 구현체가 맡는다.
// 시도 실패 로그(logGeminiError)와 단계별 소요 시간 로그(createChatTimingLogger)도 여기 둔다.

const GEMINI_UNAVAILABLE_MESSAGE =
  'Gemini recommendation pipeline is unavailable';

export type ChatTimingLogger = {
  mark: (stage: string, extra?: Record<string, unknown>) => void;
  end: (extra?: Record<string, unknown>) => void;
};

@Injectable()
export class ChatGeminiCaller {
  constructor(private readonly geminiClient: GeminiClient) {}

  createChatTimingLogger(
    flow: string,
    base: Record<string, unknown> = {},
  ): ChatTimingLogger {
    const enabled = ['1', 'true', 'yes', 'y'].includes(
      (process.env.CHAT_TIMING_LOG_ENABLED ?? '').toLowerCase(),
    );
    const startedAt = Date.now();
    let previousAt = startedAt;

    if (!enabled) {
      return {
        mark: () => undefined,
        end: () => undefined,
      };
    }

    return {
      mark: (stage, extra = {}) => {
        const now = Date.now();
        console.log('[CHAT_TIMING]', {
          flow,
          stage,
          elapsedMs: now - startedAt,
          deltaMs: now - previousAt,
          ...base,
          ...extra,
        });
        previousAt = now;
      },
      end: (extra = {}) => {
        const now = Date.now();
        console.log('[CHAT_TIMING]', {
          flow,
          stage: 'completed',
          elapsedMs: now - startedAt,
          deltaMs: now - previousAt,
          ...base,
          ...extra,
        });
      },
    };
  }

  logGeminiError(context: string, error: unknown): void {
    if (isRequestCancellationError(error)) {
      return;
    }
    const geminiError = error as {
      message?: string;
      code?: string;
      response?: {
        status?: number;
        data?: {
          error?: {
            code?: number;
            status?: string;
            message?: string;
          };
        };
      };
    };

    console.error('[CHAT] GEMINI ERROR', {
      context,
      httpStatus: geminiError.response?.status ?? null,
      errorCode: geminiError.response?.data?.error?.code ?? null,
      errorStatus: geminiError.response?.data?.error?.status ?? null,
      errorMessage:
        geminiError.response?.data?.error?.message ??
        geminiError.message ??
        null,
      networkCode: geminiError.code ?? null,
    });
  }

  // 일반 채팅 답변. 프롬프트는 ChatService.callGeminiText가 buildChatTextPrompt로 만들어 넘긴다.
  async callGeminiText(prompt: ChatTextPrompt): Promise<string> {
    return await this.geminiClient.generateText({
      modelGroup: 'text',
      systemInstruction: prompt.systemInstruction,
      contents: prompt.contents,
      generationConfig: {
        temperature: 0.7,
        responseMimeType: 'text/plain',
        maxOutputTokens: this.getGeminiTextMaxOutputTokens(),
      },
      timeoutMs: this.getGeminiTextTimeoutMs(),
      unavailableMessage: GEMINI_UNAVAILABLE_MESSAGE,
      onAttemptError: (error, { index, model }) =>
        this.logGeminiError(
          index === 0 ? 'pure-chat' : `pure-chat-fallback:${model}`,
          error,
        ),
    });
  }

  async callGeminiJson(
    prompt: string,
    options: {
      context?: string;
      timeoutMs?: number;
      systemInstruction?: string;
      temperature?: number;
    } = {},
  ): Promise<any> {
    // Gemini 공통 호출부: JSON 응답 강제와 에러 변환을 한곳에서 처리합니다.
    const context = options.context ?? 'text-json';

    return await this.geminiClient.generateJson({
      modelGroup: 'text',
      systemInstruction: options.systemInstruction,
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature: options.temperature ?? 0.2,
        responseMimeType: 'application/json',
      },
      timeoutMs: options.timeoutMs ?? this.getGeminiTextTimeoutMs(),
      unavailableMessage: GEMINI_UNAVAILABLE_MESSAGE,
      onAttemptError: (error, { index, model }) =>
        this.logGeminiError(
          index === 0 ? context : `${context}-fallback:${model}`,
          error,
        ),
    });
  }

  getGeminiTextTimeoutMs(): number {
    const parsed = Number(process.env.GEMINI_TEXT_TIMEOUT_MS ?? 45000);

    if (!Number.isFinite(parsed)) {
      return 45000;
    }

    return Math.min(Math.max(parsed, 5000), 120000);
  }

  private getGeminiTextMaxOutputTokens(): number {
    const parsed = Number(process.env.GEMINI_TEXT_MAX_OUTPUT_TOKENS ?? 900);

    if (!Number.isFinite(parsed)) {
      return 900;
    }

    return Math.min(Math.max(Math.trunc(parsed), 128), 2048);
  }

  async callGeminiJsonWithImage(
    prompt: string,
    file: Express.Multer.File,
  ): Promise<any> {
    return await this.geminiClient.generateJson({
      modelGroup: 'image',
      systemInstruction: CHAT_RESPONSE_SYSTEM_INSTRUCTION,
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: file.mimetype,
                data: file.buffer.toString('base64'),
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
      timeoutMs: 30000,
      unavailableMessage: GEMINI_UNAVAILABLE_MESSAGE,
      onAttemptError: (error, { index, model }) =>
        this.logGeminiError(
          index === 0 ? 'image-json' : `image-json-fallback:${model}`,
          error,
        ),
    });
  }
}
