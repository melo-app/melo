import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, IsNull, Repository } from 'typeorm';
import { UserEntity } from '../auth/entity/user/user.entity';
import { stripPublicMenuSourcePrefix } from '../utils/menu-name.util';
import { throwIfRequestAborted } from '../utils/request-abort.util';
import { ChatRecommendResponseDto } from './dto/response-dto/chat-recommend-response-dto';
import { ChatHistoryEntity } from './entity/chat-history.entity';
import {
  ChatConversationSessionEntity,
  ChatConversationSessionSummaryStatus,
} from './entity/chat-conversation-session.entity';
import { ChatUserMemoryEntity } from './entity/chat-user-memory.entity';
import {
  asNonEmptyString,
  inferDominantValue,
  mergeTextValues,
} from './chat-value.util';
import {
  ChatCategory,
  ChatIntentContext,
  extractMenuNamesFromPreviousUserInput,
} from './chat-intent.util';
import {
  CHAT_USER_FACT_PROVENANCE_RULES,
  ChatTextPromptContext,
} from './chat-text-prompt.util';
import {
  CHAT_RECORD_CONTEXT_DAYS,
  CHAT_STEPS_CONTEXT_DAYS,
  CHAT_WEIGHT_CONTEXT_DAYS,
  ChatContextSummaryItem,
  ChatRecordContextDays,
  ChatSessionSummaryItem,
  RecentMealRecordContextItem,
  RecentStepRecordContextItem,
  RecentWaterIntakeContextItem,
  RecentWeightRecordContextItem,
  RecentWorkoutRecordContextItem,
} from './chat-context';
import { formatKoreaDateTime } from './chat-korea-date.util';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatUserRecordReader } from './chat-user-record-reader';

// 채팅 대화 기록 저장·세션 나누기·세션 요약·장기 기억. 분리 지도(#23)의 "14 대화 기록·세션·장기 기억" 묶음(#49에서 ChatService에서 옮김).
// chat_history가 원본이고 3시간 공백으로 chat_conversation_session을 나눈다. 닫힌 세션은 백그라운드에서 요약하고,
// 7일 지난 요약은 chat_user_memory.profileTraits로 압축한다. "사용자 직접 진술:"이 있는 성향만 장기 기억으로 인정한다.
// 사용자별 요약 예약 타이머(conversationSessionIdleTimers)와 중복 실행 방지 Set(conversationMemoryMaintenanceUsers)은
// 이 provider의 필드다. 기본 스코프(싱글턴)라 앱이 떠 있는 동안 하나만 있다. 타이머는 unref()라 앱 종료를 막지 않고,
// 종료 시 따로 정리하지 않는다(ChatService에 있을 때와 같음).

const CHAT_SESSION_IDLE_MS = 3 * 60 * 60 * 1000;
const CHAT_SESSION_SUMMARY_RETENTION_MS = 5 * 24 * 60 * 60 * 1000;
const CHAT_LONG_TERM_COMPACTION_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CHAT_SUMMARY_PROCESSING_STALE_MS = 10 * 60 * 1000;
export const CHAT_RECENT_TURN_LIMIT = 8;
const CHAT_SESSION_SUMMARY_LIMIT = 10;
const CHAT_SESSION_SUMMARY_TURN_LIMIT = 50;
const CHAT_SESSION_RECONCILE_HISTORY_LIMIT = 200;
const CHAT_SESSION_MAINTENANCE_BATCH_SIZE = 2;
const CHAT_LONG_TERM_COMPACTION_BATCH_SIZE = 10;
export const CHAT_CONSUMPTION_INTERPRETATION =
  '추천 카드, 피드백 카드, AI 제안, 단순 메뉴 언급은 실제 섭취가 아니다. meal_record가 있거나 사용자가 명시적으로 먹었다고 말한 경우만 섭취 사실로 본다.';

// previous_user_input·previous_recommended_menu_names·previous_feedback_menu_names·
// previous_brand·previous_category_name·previous_meal_time은 ChatIntentContext(chat-intent.util)에서,
// 대화·기록 필드(messages ~ record_context_days)는 ChatTextPromptContext(chat-text-prompt.util)에서 정의한다.
export type ChatContextSummary = ChatIntentContext &
  ChatTextPromptContext & {
    previous_category: ChatCategory | null;
  };

export type LightweightChatContext = {
  recent_messages: Array<{
    created_at: string;
    user_input: string;
    chat_category: ChatCategory;
    assistant_intro: string | null;
    image_summary: string | null;
    recommendation_card_menu_names_not_consumed: string[];
    feedback_card_menu_names_not_consumed: string[];
    discussed_food_names_not_consumed: string[];
    brand: string | null;
  }>;
  previous_user_input: string | null;
  previous_category: ChatCategory | null;
  previous_recommendation_card_menu_names_not_consumed: string[];
  previous_feedback_card_menu_names_not_consumed: string[];
  previous_discussed_food_names_not_consumed: string[];
  previous_brand: string | null;
  previous_category_name: string | null;
  session_summaries: ChatSessionSummaryItem[];
  long_term_profile_traits: string | null;
  consumption_interpretation: string;
  recent_meal_records_3_days: RecentMealRecordContextItem[];
  recent_workout_records_3_days: RecentWorkoutRecordContextItem[];
  recent_weight_records_7_days: RecentWeightRecordContextItem[];
  recent_step_records_7_days: RecentStepRecordContextItem[];
  recent_water_intake_records_3_days: RecentWaterIntakeContextItem[];
  record_context_days?: ChatRecordContextDays;
};

@Injectable()
export class ChatConversationMemory {
  private readonly conversationMemoryMaintenanceUsers = new Set<number>();
  private readonly conversationSessionIdleTimers = new Map<
    number,
    ReturnType<typeof setTimeout>
  >();

  constructor(
    @InjectRepository(ChatHistoryEntity)
    private readonly chatHistoryRepository: Repository<ChatHistoryEntity>,
    @InjectRepository(ChatConversationSessionEntity)
    private readonly conversationSessionRepository: Repository<ChatConversationSessionEntity>,
    @InjectRepository(ChatUserMemoryEntity)
    private readonly chatUserMemoryRepository: Repository<ChatUserMemoryEntity>,
    private readonly chatGeminiCaller: ChatGeminiCaller,
    private readonly chatUserRecordReader: ChatUserRecordReader,
  ) {}

  async saveNewChatHistory(
    history: ChatHistoryEntity,
  ): Promise<ChatHistoryEntity> {
    throwIfRequestAborted();
    const savedHistory = await this.chatHistoryRepository.save(history);
    const userId = savedHistory.user?.id;

    if (userId) {
      void this.reconcileConversationSessions(userId).then(() => {
        this.scheduleConversationSessionIdleMaintenance(
          userId,
          savedHistory.createdAt ?? new Date(),
        );
      });
    }

    return savedHistory;
  }

  private scheduleConversationSessionIdleMaintenance(
    userId: number,
    lastMessageAt: Date,
  ): void {
    const existingTimer = this.conversationSessionIdleTimers.get(userId);

    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    const delay = Math.max(
      0,
      lastMessageAt.getTime() + CHAT_SESSION_IDLE_MS - Date.now(),
    );
    const timer = setTimeout(() => {
      this.conversationSessionIdleTimers.delete(userId);
      void this.reconcileConversationSessions(userId).then(() => {
        this.queueConversationMemoryMaintenance(userId);
      });
    }, delay);
    timer.unref?.();
    this.conversationSessionIdleTimers.set(userId, timer);
  }

  async getRecentChatContext(
    userId: number,
    limit = CHAT_RECENT_TURN_LIMIT,
    recordContextDays: ChatRecordContextDays = {
      meals: CHAT_RECORD_CONTEXT_DAYS,
      workouts: CHAT_RECORD_CONTEXT_DAYS,
      weights: CHAT_WEIGHT_CONTEXT_DAYS,
      steps: CHAT_STEPS_CONTEXT_DAYS,
      water: CHAT_RECORD_CONTEXT_DAYS,
    },
  ): Promise<ChatContextSummary> {
    await this.reconcileConversationSessions(userId);

    const activeSession = await this.conversationSessionRepository.findOne({
      where: {
        userId,
        closedAt: IsNull(),
      },
      order: {
        lastMessageAt: 'DESC',
        id: 'DESC',
      },
    });
    const chatHistoryList = activeSession
      ? await this.chatHistoryRepository.find({
          where: {
            user: { id: userId },
            id: Between(
              activeSession.firstHistoryId,
              activeSession.lastHistoryId,
            ),
          },
          order: {
            createdAt: 'DESC',
            id: 'DESC',
          },
          take: Math.min(Math.max(limit, 1), CHAT_RECENT_TURN_LIMIT),
        })
      : [];
    const messages = chatHistoryList
      .reverse()
      .map((chatHistory) => this.toChatContextSummaryItem(chatHistory))
      .filter((item): item is ChatContextSummaryItem => !!item);
    const previousMessage = messages[messages.length - 1] ?? null;
    const summaryCutoff = new Date(
      Date.now() - CHAT_SESSION_SUMMARY_RETENTION_MS,
    );
    const summarizedSessions = await this.conversationSessionRepository
      .createQueryBuilder('session')
      .where('session.userId = :userId', { userId })
      .andWhere('session.summaryStatus = :summaryStatus', {
        summaryStatus: ChatConversationSessionSummaryStatus.COMPLETED,
      })
      .andWhere('session.closedAt >= :summaryCutoff', { summaryCutoff })
      .andWhere('session.summary IS NOT NULL')
      .orderBy('session.closedAt', 'DESC')
      .addOrderBy('session.id', 'DESC')
      .take(CHAT_SESSION_SUMMARY_LIMIT)
      .getMany();
    const memory = await this.chatUserMemoryRepository.findOneBy({ userId });
    const [
      recentMealRecords,
      recentWorkoutRecords,
      recentWeightRecords,
      recentStepRecords,
      recentWaterIntakeRecords,
    ] = await Promise.all([
      this.chatUserRecordReader.getRecentMealRecordContext(
        userId,
        recordContextDays.meals,
      ),
      this.chatUserRecordReader.getRecentWorkoutRecordContext(
        userId,
        recordContextDays.workouts,
      ),
      this.chatUserRecordReader.getRecentWeightRecordContext(
        userId,
        recordContextDays.weights,
      ),
      this.chatUserRecordReader.getRecentStepRecordContext(
        userId,
        recordContextDays.steps,
      ),
      this.chatUserRecordReader.getRecentWaterIntakeContext(
        userId,
        recordContextDays.water,
      ),
    ]);

    this.queueConversationMemoryMaintenance(userId);

    return {
      messages,
      session_summaries: summarizedSessions.reverse().map((session) => ({
        started_at: formatKoreaDateTime(session.startedAt),
        ended_at: formatKoreaDateTime(
          session.closedAt ?? session.lastMessageAt,
        ),
        summary: session.summary,
      })),
      long_term_profile_traits: this.normalizeVerifiedProfileTraits(
        memory?.profileTraits,
      ),
      recent_meal_records_3_days: recentMealRecords,
      recent_workout_records_3_days: recentWorkoutRecords,
      recent_weight_records_7_days: recentWeightRecords,
      recent_step_records_7_days: recentStepRecords,
      recent_water_intake_records_3_days: recentWaterIntakeRecords,
      record_context_days: recordContextDays,
      previous_user_input: previousMessage?.user_input ?? null,
      previous_category: previousMessage?.chat_category ?? null,
      previous_recommended_menu_names:
        previousMessage?.recommended_menu_names ?? [],
      previous_feedback_menu_names: previousMessage?.feedback_menu_names ?? [],
      previous_brand: previousMessage?.desired_brand ?? null,
      previous_category_name: previousMessage?.desired_category ?? null,
      previous_meal_time: previousMessage?.meal_time ?? null,
    };
  }

  private async reconcileConversationSessions(userId: number): Promise<void> {
    try {
      await this.conversationSessionRepository.manager.transaction(
        async (manager) => {
          const lockedUser = await manager
            .getRepository(UserEntity)
            .createQueryBuilder('user')
            .setLock('pessimistic_write')
            .where('user.id = :userId', { userId })
            .getOne();

          if (!lockedUser) {
            return;
          }

          const sessionRepository = manager.getRepository(
            ChatConversationSessionEntity,
          );
          const historyRepository = manager.getRepository(ChatHistoryEntity);
          let latestSession = await sessionRepository.findOne({
            where: { userId },
            order: { lastHistoryId: 'DESC', id: 'DESC' },
          });
          const untrackedHistories = await this.loadUntrackedSessionHistories(
            userId,
            latestSession?.lastHistoryId ?? null,
            historyRepository,
          );

          for (const history of untrackedHistories) {
            const historyCreatedAt = history.createdAt ?? new Date();
            const startsNewSession =
              !latestSession ||
              historyCreatedAt.getTime() -
                latestSession.lastMessageAt.getTime() >=
                CHAT_SESSION_IDLE_MS;

            if (startsNewSession) {
              if (latestSession && !latestSession.closedAt) {
                latestSession.closedAt = latestSession.lastMessageAt;
                latestSession.summaryStatus =
                  ChatConversationSessionSummaryStatus.PENDING;
                latestSession = await sessionRepository.save(latestSession);
              }

              latestSession = await sessionRepository.save(
                sessionRepository.create({
                  userId,
                  firstHistoryId: history.id,
                  lastHistoryId: history.id,
                  startedAt: historyCreatedAt,
                  lastMessageAt: historyCreatedAt,
                  closedAt: null,
                  messageCount: 1,
                  summarizedMessageCount: 0,
                  summary: null,
                  summaryStatus: ChatConversationSessionSummaryStatus.PENDING,
                  summaryUpdatedAt: null,
                }),
              );
              continue;
            }

            latestSession.lastHistoryId = history.id;
            latestSession.lastMessageAt = historyCreatedAt;
            latestSession.messageCount += 1;
            latestSession = await sessionRepository.save(latestSession);
          }

          if (
            latestSession &&
            !latestSession.closedAt &&
            Date.now() - latestSession.lastMessageAt.getTime() >=
              CHAT_SESSION_IDLE_MS
          ) {
            latestSession.closedAt = latestSession.lastMessageAt;
            latestSession.summaryStatus =
              ChatConversationSessionSummaryStatus.PENDING;
            await sessionRepository.save(latestSession);
          }
        },
      );
    } catch (error) {
      console.warn('[CHAT] conversation session reconciliation failed', {
        userId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async loadUntrackedSessionHistories(
    userId: number,
    lastHistoryId: number | null,
    historyRepository = this.chatHistoryRepository,
  ): Promise<ChatHistoryEntity[]> {
    const query = historyRepository
      .createQueryBuilder('history')
      .innerJoin('history.user', 'user')
      .where('user.id = :userId', { userId });

    if (lastHistoryId !== null) {
      return await query
        .andWhere('history.id > :lastHistoryId', { lastHistoryId })
        .orderBy('history.id', 'ASC')
        .take(CHAT_SESSION_RECONCILE_HISTORY_LIMIT)
        .getMany();
    }

    const histories = await query
      .orderBy('history.id', 'DESC')
      .take(CHAT_SESSION_RECONCILE_HISTORY_LIMIT)
      .getMany();

    return histories.reverse();
  }

  private queueConversationMemoryMaintenance(userId: number): void {
    if (this.conversationMemoryMaintenanceUsers.has(userId)) {
      return;
    }

    this.conversationMemoryMaintenanceUsers.add(userId);
    void this.runConversationMemoryMaintenance(userId)
      .catch((error) => {
        console.warn('[CHAT] conversation memory maintenance failed', {
          userId,
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        this.conversationMemoryMaintenanceUsers.delete(userId);
      });
  }

  private async runConversationMemoryMaintenance(
    userId: number,
  ): Promise<void> {
    await this.retryStaleConversationSummaries(userId);

    const sessions = await this.conversationSessionRepository
      .createQueryBuilder('session')
      .where('session.userId = :userId', { userId })
      .andWhere('session.closedAt IS NOT NULL')
      .andWhere('session.summaryStatus IN (:...statuses)', {
        statuses: [
          ChatConversationSessionSummaryStatus.PENDING,
          ChatConversationSessionSummaryStatus.FAILED,
        ],
      })
      .orderBy('session.closedAt', 'ASC')
      .addOrderBy('session.id', 'ASC')
      .take(CHAT_SESSION_MAINTENANCE_BATCH_SIZE)
      .getMany();

    for (const session of sessions) {
      const claimed = await this.conversationSessionRepository
        .createQueryBuilder()
        .update(ChatConversationSessionEntity)
        .set({
          summaryStatus: ChatConversationSessionSummaryStatus.PROCESSING,
          summaryUpdatedAt: new Date(),
        })
        .where('id = :sessionId', { sessionId: session.id })
        .andWhere('summaryStatus IN (:...claimableStatuses)', {
          claimableStatuses: [
            ChatConversationSessionSummaryStatus.PENDING,
            ChatConversationSessionSummaryStatus.FAILED,
          ],
        })
        .execute();

      if (claimed.affected !== 1) {
        continue;
      }

      session.summaryStatus = ChatConversationSessionSummaryStatus.PROCESSING;
      session.summaryUpdatedAt = new Date();

      try {
        await this.summarizeConversationSession(session);
      } catch (error) {
        console.warn('[CHAT] conversation session summary failed', {
          userId,
          sessionId: session.id,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    await this.compactOldConversationSummaries(userId);
  }

  private async retryStaleConversationSummaries(userId: number): Promise<void> {
    const staleCutoff = new Date(Date.now() - CHAT_SUMMARY_PROCESSING_STALE_MS);

    await this.conversationSessionRepository
      .createQueryBuilder()
      .update(ChatConversationSessionEntity)
      .set({
        summaryStatus: ChatConversationSessionSummaryStatus.FAILED,
      })
      .where('userId = :userId', { userId })
      .andWhere('summaryStatus = :processingStatus', {
        processingStatus: ChatConversationSessionSummaryStatus.PROCESSING,
      })
      .andWhere(
        '(summaryUpdatedAt IS NULL OR summaryUpdatedAt < :staleCutoff)',
        {
          staleCutoff,
        },
      )
      .execute();
  }

  private async summarizeConversationSession(
    session: ChatConversationSessionEntity,
  ): Promise<void> {
    try {
      const histories = await this.chatHistoryRepository.find({
        where: {
          user: { id: session.userId },
          id: Between(session.firstHistoryId, session.lastHistoryId),
        },
        order: { id: 'DESC' },
        take: CHAT_SESSION_SUMMARY_TURN_LIMIT,
      });
      histories.reverse();
      const transcript = histories.map((history) =>
        this.toConversationSummaryTranscriptItem(history),
      );
      const data = await this.chatGeminiCaller.callGeminiJson(
        `다음은 한 사용자의 식단 코치 대화 세션이야. 이후 대화에서 유용한 사실만 한국어 200~300자로 요약해줘.

${CHAT_USER_FACT_PROVENANCE_RULES}

[세션 요약 규칙]
- transcript의 user_input은 사용자 발언이고 assistant는 AI 답변이야. assistant 내용을 사용자 발언으로 바꾸지 마.
- 추천 카드, 피드백 카드, AI 제안, 단순 메뉴 언급은 실제 섭취로 기록하지 마.
- confirmed_meal_record가 있거나 사용자가 user_input에서 명시적으로 먹었다고 말한 경우만 섭취 사실로 요약해.
- 사용자가 직접 밝힌 목표, 선호, 기피는 "사용자 직접 진술:"이라는 출처 표시와 함께 적어.
- 질문이나 일회성 요청은 장기 목표·선호로 요약하지 말고, 후속 질문에 꼭 필요한 현재 맥락으로만 적어.
- 추측하거나 건강 상태를 진단하지 마.
- JSON으로 {"summary":"..."}만 반환해.

대화:
${JSON.stringify(transcript)}`,
        { timeoutMs: this.chatGeminiCaller.getGeminiTextTimeoutMs() },
      );
      const summary = asNonEmptyString(data?.summary)?.slice(0, 300);

      if (!summary) {
        throw new Error('Gemini returned an empty conversation summary');
      }

      session.summary = summary;
      session.summarizedMessageCount = histories.length;
      session.summaryStatus = ChatConversationSessionSummaryStatus.COMPLETED;
      session.summaryUpdatedAt = new Date();
      await this.conversationSessionRepository.save(session);
    } catch (error) {
      session.summaryStatus = ChatConversationSessionSummaryStatus.FAILED;
      session.summaryUpdatedAt = new Date();
      await this.conversationSessionRepository.save(session);
      throw error;
    }
  }

  private toConversationSummaryTranscriptItem(
    history: ChatHistoryEntity,
  ): Record<string, unknown> {
    const payload = history.response_payload ?? {};
    const recommendations = Array.isArray(payload.recommendations)
      ? payload.recommendations
      : [];
    const feedbackMenus = Array.isArray(payload.feedback?.menus)
      ? payload.feedback.menus
      : [];
    const menuNamesById = new Map<number, string>();

    [...recommendations, ...feedbackMenus].forEach((menu) => {
      const menuId = Number(menu?.menu_id);
      const menuName = asNonEmptyString(menu?.menu_name);

      if (Number.isInteger(menuId) && menuName) {
        menuNamesById.set(menuId, stripPublicMenuSourcePrefix(menuName));
      }
    });

    const confirmedMealRecord = history.meal_record
      ? {
          time: history.meal_record.time,
          menus: history.meal_record.menu_ids.map((menuId, index) => ({
            menu_id: menuId,
            menu_name: menuNamesById.get(menuId) ?? null,
            quantity_g: history.meal_record.menu_quantities[index] ?? null,
          })),
        }
      : null;

    return {
      user_input: history.input_text,
      assistant: {
        category: payload.chat_category ?? null,
        intro: asNonEmptyString(payload.intro_message)?.slice(0, 500) ?? null,
        answer:
          asNonEmptyString(payload.general_answer)?.slice(0, 1000) ?? null,
        image_summary:
          asNonEmptyString(payload.image_summary)?.slice(0, 500) ?? null,
      },
      suggested_menu_names_not_consumed: mergeTextValues(
        recommendations.map((menu) => menu?.menu_name),
        feedbackMenus.map((menu) => menu?.menu_name),
      )
        .map((name) => stripPublicMenuSourcePrefix(name))
        .slice(0, 10),
      confirmed_meal_record: confirmedMealRecord,
    };
  }

  private async compactOldConversationSummaries(userId: number): Promise<void> {
    const compactionCutoff = new Date(
      Date.now() - CHAT_LONG_TERM_COMPACTION_AGE_MS,
    );
    const sessions = await this.conversationSessionRepository
      .createQueryBuilder('session')
      .where('session.userId = :userId', { userId })
      .andWhere('session.summaryStatus = :summaryStatus', {
        summaryStatus: ChatConversationSessionSummaryStatus.COMPLETED,
      })
      .andWhere('session.closedAt < :compactionCutoff', { compactionCutoff })
      .andWhere('session.summary IS NOT NULL')
      .orderBy('session.closedAt', 'ASC')
      .addOrderBy('session.id', 'ASC')
      .take(CHAT_LONG_TERM_COMPACTION_BATCH_SIZE)
      .getMany();

    if (sessions.length === 0) {
      return;
    }

    const existingMemory = await this.chatUserMemoryRepository.findOneBy({
      userId,
    });
    const data = await this.chatGeminiCaller.callGeminiJson(
      `다음 세션 요약에서 앞으로도 유용한 장기 식단 성향만 압축해줘.

${CHAT_USER_FACT_PROVENANCE_RULES}

[장기 기억 압축 규칙]
- 기존 성향과 세션 요약은 모두 AI가 만든 2차 자료이므로 그 자체만으로 사실이 아니야.
- 세션 요약에서 "사용자 직접 진술:"로 출처가 표시된 목표·선호·기피만 장기 성향 후보로 인정해.
- 한 번의 질문, 추천 요청, AI 조언, 메뉴의 영양 특성은 장기 성향으로 저장하지 마.
- 기존 성향도 새 세션 요약의 사용자 직접 진술로 뒷받침되지 않으면 제거해.
- 추천받은 메뉴와 실제 섭취를 혼동하지 마.
- 일회성 상황, 추측, 민감정보, 건강 진단은 저장하지 마.
- 유지할 근거가 없으면 profile_traits를 null로 반환해.
- 유지할 각 성향은 반드시 "사용자 직접 진술:"로 시작해. 이 출처 표시가 없는 profile_traits는 서버에서 폐기돼.
- JSON으로 {"profile_traits":"... 또는 null"}만 반환해.

기존 성향:
${existingMemory?.profileTraits ?? '없음'}

세션 요약:
${JSON.stringify(
  sessions.map((session) => ({
    ended_at: (session.closedAt ?? session.lastMessageAt).toISOString(),
    summary: session.summary,
  })),
)}`,
      { timeoutMs: this.chatGeminiCaller.getGeminiTextTimeoutMs() },
    );
    const generatedTraits = this.normalizeVerifiedProfileTraits(
      data?.profile_traits,
    );
    const memory =
      existingMemory ??
      this.chatUserMemoryRepository.create({
        userId,
        profileTraits: null,
        lastCompactedAt: null,
      });

    memory.profileTraits = generatedTraits
      ? generatedTraits.slice(0, 2000)
      : null;
    memory.lastCompactedAt = new Date();
    await this.chatUserMemoryRepository.save(memory);

    await this.conversationSessionRepository
      .createQueryBuilder()
      .update(ChatConversationSessionEntity)
      .set({
        summaryStatus: ChatConversationSessionSummaryStatus.COMPACTED,
      })
      .whereInIds(sessions.map((session) => session.id))
      .execute();
  }

  private toChatContextSummaryItem(
    chatHistory: ChatHistoryEntity,
  ): ChatContextSummaryItem | null {
    const payload = chatHistory.response_payload as
      | (ChatRecommendResponseDto & { image_summary?: string })
      | undefined;
    const chatCategory = payload?.chat_category;

    if (
      chatCategory !== 'recommendation' &&
      chatCategory !== 'feedback' &&
      chatCategory !== 'general'
    ) {
      return null;
    }

    const recommendedMenus =
      payload.recommendations
        ?.map((item) => stripPublicMenuSourcePrefix(item.menu_name))
        .filter((menuName): menuName is string => !!menuName)
        .slice(0, 10) ?? [];
    const feedbackMenus =
      payload.feedback?.menus
        ?.map((item) => stripPublicMenuSourcePrefix(item.menu_name))
        .filter((menuName): menuName is string => !!menuName)
        .slice(0, 10) ?? [];
    const recommendationBrands =
      payload.recommendations
        ?.map((item) => item.brand)
        .filter((brand): brand is string => !!brand) ?? [];
    const feedbackBrands =
      payload.feedback?.menus
        ?.map((item) => item.brand)
        .filter((brand): brand is string => !!brand) ?? [];

    return {
      created_at: formatKoreaDateTime(chatHistory.createdAt),
      user_input: chatHistory.input_text,
      chat_category: chatCategory,
      intro_message:
        asNonEmptyString(payload.general_answer) ??
        asNonEmptyString(payload.intro_message),
      image_summary:
        asNonEmptyString(payload.image_summary)?.slice(0, 500) ?? null,
      recommended_menu_names: recommendedMenus,
      feedback_menu_names: feedbackMenus,
      desired_brand: inferDominantValue([
        ...recommendationBrands,
        ...feedbackBrands,
      ]),
      desired_category: null,
      meal_time: null,
    };
  }

  // 대화 문맥을 Gemini 프롬프트에 넣을 가벼운 형태로 바꾼다. 추천·피드백 카드 메뉴는 섭취가 아니라는 이름을 붙인다.
  toLightweightChatContext(
    chatContext: ChatContextSummary,
  ): LightweightChatContext {
    return {
      recent_messages: chatContext.messages.map((message) => ({
        created_at: message.created_at,
        user_input: message.user_input,
        chat_category: message.chat_category,
        assistant_intro: message.intro_message,
        image_summary: message.image_summary,
        recommendation_card_menu_names_not_consumed:
          message.recommended_menu_names.slice(0, 5),
        feedback_card_menu_names_not_consumed:
          message.feedback_menu_names.slice(0, 5),
        discussed_food_names_not_consumed: mergeTextValues(
          message.feedback_menu_names,
          message.recommended_menu_names,
          extractMenuNamesFromPreviousUserInput(message.user_input),
        ).slice(0, 5),
        brand: message.desired_brand,
      })),
      previous_user_input: chatContext.previous_user_input,
      previous_category: chatContext.previous_category,
      previous_recommendation_card_menu_names_not_consumed:
        chatContext.previous_recommended_menu_names.slice(0, 5),
      previous_feedback_card_menu_names_not_consumed:
        chatContext.previous_feedback_menu_names.slice(0, 5),
      previous_discussed_food_names_not_consumed: mergeTextValues(
        chatContext.previous_feedback_menu_names,
        chatContext.previous_recommended_menu_names,
        extractMenuNamesFromPreviousUserInput(chatContext.previous_user_input),
      ).slice(0, 5),
      previous_brand: chatContext.previous_brand,
      previous_category_name: chatContext.previous_category_name,
      session_summaries: chatContext.session_summaries,
      long_term_profile_traits: chatContext.long_term_profile_traits,
      consumption_interpretation: CHAT_CONSUMPTION_INTERPRETATION,
      recent_meal_records_3_days: chatContext.recent_meal_records_3_days,
      recent_workout_records_3_days: chatContext.recent_workout_records_3_days,
      recent_weight_records_7_days: chatContext.recent_weight_records_7_days,
      recent_step_records_7_days: chatContext.recent_step_records_7_days,
      recent_water_intake_records_3_days:
        chatContext.recent_water_intake_records_3_days ?? [],
      record_context_days: chatContext.record_context_days,
    };
  }

  // "사용자 직접 진술:" 출처 표시가 있는 장기 성향만 인정한다. 식당 추천 문맥(ChatService)도 쓴다.
  normalizeVerifiedProfileTraits(value: unknown): string | null {
    const traits = asNonEmptyString(value);

    return traits?.includes('사용자 직접 진술:') ? traits : null;
  }
}
