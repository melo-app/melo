import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import { UserEntity } from '../auth/entity/user/user.entity';
import { MenuEntity } from '../home/entity/menu.entity';
import { MealMenuEntity } from '../home/entity/meal-menu.entity';
import { MenuSetEntity } from '../home/entity/menu-set.entity';
import { roundToOneDecimal } from '../utils/number.util';
import {
  canonicalizeMenuSearchName,
  isGenericPlainSaltName,
  normalizeMenuSearchName,
  stripPublicMenuSourcePrefix,
} from '../utils/menu-name.util';
import { ChatHistoryEntity } from './entity/chat-history.entity';
import { ChatMealRecordRequestDto } from './dto/request-dto/chat-meal-record-request-dto';
import { ChatMealRecordDeleteRequestDto } from './dto/request-dto/chat-meal-record-delete-request-dto';
import { ChatUserMenuSearchRequestDto } from './dto/request-dto/chat-user-menu-search-request-dto';
import { ChatUserMenuSearchResponseDto } from './dto/response-dto/chat-user-menu-search-response-dto';
import { ChatMealRecordParseRequestDto } from './dto/request-dto/chat-meal-record-parse-request-dto';
import { ChatMealRecordParseResponseDto } from './dto/response-dto/chat-meal-record-parse-response-dto';
import {
  asNonEmptyString,
  asNullableNumber,
  inferDominantValue,
} from './chat-value.util';
import { normalizeMenuMatchText } from './menu-text-similarity.util';
import {
  ParsedChatIntent,
  emptyIntentConditionGroup,
  emptyNutritionConstraints,
} from './chat-intent.util';
import {
  buildNormalizedMenuNameSqlExpression,
  isValidGenericMenuCandidateName,
  normalizeGenericMenuCandidateName,
} from './chat-meal-record-menu-name.util';
import { CHAT_RESPONSE_SYSTEM_INSTRUCTION } from './chat-text-prompt.util';
import { ChatGeminiCaller } from './chat-gemini-caller';
import { ChatConversationMemory } from './chat-conversation-memory';
import { ChatGenericMenuMatcher } from './chat-generic-menu-matcher';

// 채팅 자연어 식사 기록·사용자 메뉴 검색. 분리 지도(#23)의 "13 자연어 식사 기록" 묶음(#50에서 ChatService에서 옮김).
// 컨트롤러가 바로 부르는 진입점(recordMealFromChat·searchUserMenusForChat·deleteMealRecordFromChat·parseMealRecordFromChatText)과,
// parseMealRecordFromChatText가 부르는 단계(generateMealRecordParsePlanWithGemini → findMealRecordMenusMentionedExactlyInText →
// pickExactTextMenuForMealRecordItem)가 있다. parseMealRecordFromChatText는 #50에서 ChatService에 남겼다가, 묶음 11이
// ChatGenericMenuMatcher가 된 #59에서 옮겼다(#50 결정 1). 매칭은 chatGenericMenuMatcher, 기록 저장은 chatConversationMemory로 부른다.

export type ChatMealRecordParsedItem = {
  name: string;
  brand: string | null;
  category: string | null;
  quantityG: number;
};

export type ChatMealRecordParsedPlan = {
  items: ChatMealRecordParsedItem[];
  time: number | null;
  date: string | null;
};

type ChatUserMenuSearchRawRow = {
  menu_id: number | string;
  menu_name: string;
  menu_display_name?: string;
  menu_search_name: string | null;
  menu_canonical_name: string | null;
  record_count: number | string;
  source_priority: number | string;
  source_type?: 'menu' | 'set';
};

type ChatUserMenuSearchDebugRow = {
  id: number | string;
  name: string;
  displayName: string;
  searchName: string | null;
  canonicalName: string | null;
  recordCount: number;
  sourcePriority?: number;
  sourceType?: 'menu' | 'set';
};

@Injectable()
export class ChatMealRecorder {
  constructor(
    @InjectRepository(MenuEntity)
    private readonly menuRepository: Repository<MenuEntity>,
    @InjectRepository(MenuSetEntity)
    private readonly menuSetRepository: Repository<MenuSetEntity>,
    @InjectRepository(MealMenuEntity)
    private readonly mealMenuRepository: Repository<MealMenuEntity>,
    @InjectRepository(ChatHistoryEntity)
    private readonly chatHistoryRepository: Repository<ChatHistoryEntity>,
    private readonly chatGeminiCaller: ChatGeminiCaller,
    private readonly chatConversationMemory: ChatConversationMemory,
    private readonly chatGenericMenuMatcher: ChatGenericMenuMatcher,
  ) {}

  async recordMealFromChat(
    user: UserEntity,
    chatMealRecordRequestDto: ChatMealRecordRequestDto,
  ): Promise<void> {
    const { chat_id, time, menu_ids, menu_quantities, menu_input_modes } =
      chatMealRecordRequestDto;

    if (
      menu_ids.length !== menu_quantities.length ||
      menu_ids.length !== menu_input_modes.length
    ) {
      throw new BadRequestException(
        'menu_ids, menu_quantities and menu_input_modes must have the same length',
      );
    }

    const chatHistory = await this.getRequiredMealRecordChatHistory(
      user.id,
      chat_id,
    );

    chatHistory.meal_record = {
      time,
      menu_ids,
      menu_quantities,
      menu_input_modes,
    };

    await this.chatHistoryRepository.save(chatHistory);
  }

  private async findMealRecordMenuSetIdsMentionedInText(
    userId: number,
    input: string,
  ): Promise<number[]> {
    const normalizedInput = normalizeMenuMatchText(input);

    if (!normalizedInput) {
      return [];
    }

    const menuSets = await this.menuSetRepository
      .createQueryBuilder('menuSet')
      .innerJoin('menuSet.user', 'user')
      .select(['menuSet.id', 'menuSet.name'])
      .where('user.id = :userId', { userId })
      .orderBy('menuSet.id', 'DESC')
      .getMany();

    const matchedSetIds: number[] = [];
    const usedSetIds = new Set<number>();

    menuSets.forEach((menuSet) => {
      const setName = menuSet.name?.trim() ?? '';
      const normalizedSetName = normalizeMenuMatchText(setName);
      const normalizedSetDisplayName = normalizeMenuMatchText(
        this.toChatUserMenuSearchSetDisplayName(setName),
      );

      if (!normalizedSetName || usedSetIds.has(menuSet.id)) {
        return;
      }

      const isShortOrGenericName = normalizedSetName.length < 3;
      const isMatched = isShortOrGenericName
        ? normalizedInput.includes(normalizedSetDisplayName)
        : normalizedInput.includes(normalizedSetName) ||
          normalizedInput.includes(normalizedSetDisplayName);

      if (!isMatched) {
        return;
      }

      usedSetIds.add(menuSet.id);
      matchedSetIds.push(menuSet.id);
    });

    return matchedSetIds;
  }

  async findMealRecordMenusMentionedExactlyInText(
    userId: number,
    input: string,
    candidateNames: string[],
  ): Promise<MenuEntity[]> {
    const normalizedInput = normalizeMenuMatchText(input);
    const normalizedCandidateNames = Array.from(
      new Set(
        candidateNames
          .map((name) => normalizeMenuMatchText(name))
          .filter((name) => name.length > 0),
      ),
    );

    if (!normalizedInput || normalizedCandidateNames.length === 0) {
      return [];
    }

    const normalizedMenuNameExpression =
      buildNormalizedMenuNameSqlExpression('menu');
    const builder = this.menuRepository
      .createQueryBuilder('menu')
      .leftJoinAndSelect('menu.user', 'user')
      .where(
        new Brackets((qb) => {
          qb.where('user.id IS NULL').orWhere('user.id = :userId', {
            userId,
          });
        }),
      )
      .andWhere('menu.is_deleted = :isDeleted', { isDeleted: 0 })
      .andWhere(
        new Brackets((qb) => {
          normalizedCandidateNames.forEach((candidateName, index) => {
            const parameterName = `mealRecordCandidate${index}`;
            const condition = `${normalizedMenuNameExpression} LIKE :${parameterName}`;

            if (index === 0) {
              qb.where(condition, {
                [parameterName]: `%${candidateName}%`,
              });
              return;
            }

            qb.orWhere(condition, {
              [parameterName]: `%${candidateName}%`,
            });
          });
        }),
      )
      .take(2000);

    const menus = await builder.getMany();

    return menus
      .filter((menu) => {
        const normalizedMenuName = normalizeMenuMatchText(
          stripPublicMenuSourcePrefix(menu.name),
        );

        return (
          normalizedMenuName.length >= 2 &&
          normalizedInput.includes(normalizedMenuName)
        );
      })
      .sort((left, right) => {
        const leftName = normalizeMenuMatchText(
          stripPublicMenuSourcePrefix(left.name),
        );
        const rightName = normalizeMenuMatchText(
          stripPublicMenuSourcePrefix(right.name),
        );

        if (leftName.length !== rightName.length) {
          return rightName.length - leftName.length;
        }

        return left.id - right.id;
      });
  }

  pickExactTextMenuForMealRecordItem(
    item: ChatMealRecordParsedItem,
    exactTextMenus: MenuEntity[],
    usedMenuIds: Set<number>,
  ): MenuEntity | null {
    const normalizedItemName = normalizeMenuMatchText(item.name);

    if (!normalizedItemName) {
      return null;
    }

    const matchedMenu = exactTextMenus.find((menu) => {
      if (usedMenuIds.has(menu.id)) {
        return false;
      }

      const normalizedMenuName = normalizeMenuMatchText(
        stripPublicMenuSourcePrefix(menu.name),
      );

      return (
        normalizedMenuName === normalizedItemName ||
        normalizedMenuName.includes(normalizedItemName) ||
        normalizedItemName.includes(normalizedMenuName)
      );
    });

    if (!matchedMenu) {
      return null;
    }

    usedMenuIds.add(matchedMenu.id);
    return matchedMenu;
  }

  async searchUserMenusForChat(
    user: UserEntity,
    dto: ChatUserMenuSearchRequestDto,
  ): Promise<ChatUserMenuSearchResponseDto> {
    const keyword = dto.text.trim();
    const response = new ChatUserMenuSearchResponseDto();
    response.name = [];

    if (!keyword) {
      return response;
    }

    const searchName = normalizeMenuSearchName(keyword);
    const canonicalName = canonicalizeMenuSearchName(keyword);
    const keywordPattern = `%${keyword}%`;
    const searchNamePattern = `%${searchName}%`;
    const canonicalNamePattern = `%${canonicalName}%`;

    const menuSetRows = await this.menuSetRepository
      .createQueryBuilder('menuSet')
      .innerJoin('menuSet.user', 'setUser')
      .select('menuSet.id', 'menu_id')
      .addSelect('menuSet.name', 'menu_name')
      .where('setUser.id = :userId', { userId: user.id })
      .orderBy('menuSet.id', 'DESC')
      .getRawMany<{
        menu_id: number | string;
        menu_name: string;
      }>();
    const matchedMenuSetRows: ChatUserMenuSearchRawRow[] = menuSetRows
      .map((row) => {
        const setName = row.menu_name?.trim() ?? '';
        const displayName = this.toChatUserMenuSearchSetDisplayName(setName);

        return {
          menu_id: row.menu_id,
          menu_name: setName,
          menu_display_name: displayName,
          menu_search_name: normalizeMenuSearchName(displayName),
          menu_canonical_name: canonicalizeMenuSearchName(displayName),
          record_count: 0,
          source_priority: 0,
          source_type: 'set' as const,
        };
      })
      .filter(
        (row) =>
          this.getChatUserMenuSearchMatchScore(
            row,
            keyword,
            searchName,
            canonicalName,
          ) < 3,
      )
      .slice(0, 30);

    const personalRows = await this.menuRepository
      .createQueryBuilder('menu')
      .leftJoin('menu.user', 'menuUser')
      .select('menu.id', 'menu_id')
      .addSelect('menu.name', 'menu_name')
      .addSelect('menu.search_name', 'menu_search_name')
      .addSelect('menu.canonical_name', 'menu_canonical_name')
      .addSelect('0', 'record_count')
      .addSelect('0', 'source_priority')
      .where('menuUser.id = :userId', { userId: user.id })
      .andWhere('menu.is_deleted = :isDeleted', { isDeleted: 0 })
      .andWhere(
        new Brackets((qb) => {
          qb.where('menu.name LIKE :keywordPattern', {
            keywordPattern,
          });

          if (searchName) {
            qb.orWhere('menu.search_name LIKE :searchNamePattern', {
              searchNamePattern,
            });
          }

          if (canonicalName) {
            qb.orWhere('menu.canonical_name LIKE :canonicalNamePattern', {
              canonicalNamePattern,
            });
          }
        }),
      )
      .take(30)
      .getRawMany<ChatUserMenuSearchRawRow>();

    const frequentMenuIdRows = await this.mealMenuRepository
      .createQueryBuilder('mealMenu')
      .innerJoin('mealMenu.meal', 'meal')
      .innerJoin('meal.user', 'mealUser')
      .innerJoin('mealMenu.menu', 'menu')
      .select('menu.id', 'menu_id')
      .addSelect('COUNT(mealMenu.id)', 'record_count')
      .where('mealUser.id = :userId', { userId: user.id })
      .andWhere('menu.is_deleted = :isDeleted', { isDeleted: 0 })
      .groupBy('menu.id')
      .orderBy('record_count', 'DESC')
      .addOrderBy('menu.id', 'ASC')
      .limit(20)
      .getRawMany<{
        menu_id: number | string;
        record_count: number | string;
      }>();
    const frequentMenuCounts = new Map<number, number>(
      frequentMenuIdRows.map((row) => [
        Number(row.menu_id),
        Number(row.record_count) || 0,
      ]),
    );
    const frequentMenuIds = Array.from(frequentMenuCounts.keys());
    const frequentRows =
      frequentMenuIds.length > 0
        ? await this.menuRepository
            .createQueryBuilder('menu')
            .select('menu.id', 'menu_id')
            .addSelect('menu.name', 'menu_name')
            .addSelect('menu.search_name', 'menu_search_name')
            .addSelect('menu.canonical_name', 'menu_canonical_name')
            .addSelect('1', 'source_priority')
            .where('menu.id IN (:...frequentMenuIds)', { frequentMenuIds })
            .andWhere('menu.is_deleted = :isDeleted', { isDeleted: 0 })
            .andWhere(
              new Brackets((qb) => {
                qb.where('menu.name LIKE :keywordPattern', {
                  keywordPattern,
                });

                if (searchName) {
                  qb.orWhere('menu.search_name LIKE :searchNamePattern', {
                    searchNamePattern,
                  });
                }

                if (canonicalName) {
                  qb.orWhere('menu.canonical_name LIKE :canonicalNamePattern', {
                    canonicalNamePattern,
                  });
                }
              }),
            )
            .getRawMany<Omit<ChatUserMenuSearchRawRow, 'record_count'>>()
        : [];
    const frequentRowsWithCounts: ChatUserMenuSearchRawRow[] = frequentRows.map(
      (row) => ({
        ...row,
        record_count: frequentMenuCounts.get(Number(row.menu_id)) ?? 0,
      }),
    );

    const frequentTop20DebugRows =
      frequentMenuIds.length > 0
        ? await this.menuRepository
            .createQueryBuilder('menu')
            .select('menu.id', 'menu_id')
            .addSelect('menu.name', 'menu_name')
            .addSelect('menu.search_name', 'menu_search_name')
            .addSelect('menu.canonical_name', 'menu_canonical_name')
            .where('menu.id IN (:...frequentMenuIds)', { frequentMenuIds })
            .andWhere('menu.is_deleted = :isDeleted', { isDeleted: 0 })
            .getRawMany<
              Omit<ChatUserMenuSearchRawRow, 'record_count' | 'source_priority'>
            >()
        : [];

    console.log('[CHAT_MENU_SEARCH_DEBUG]', {
      userId: user.id,
      keyword,
      normalizedKeyword: searchName,
      canonicalKeyword: canonicalName,
      personalMatches: personalRows.map((row) =>
        this.toChatUserMenuSearchDebugRow(row),
      ),
      frequentTop20: frequentTop20DebugRows.map((row) =>
        this.toChatUserMenuSearchDebugRow({
          ...row,
          record_count: frequentMenuCounts.get(Number(row.menu_id)) ?? 0,
          source_priority: 1,
        }),
      ),
      frequentMatches: frequentRowsWithCounts.map((row) =>
        this.toChatUserMenuSearchDebugRow(row),
      ),
      setMatches: matchedMenuSetRows.map((row) =>
        this.toChatUserMenuSearchDebugRow(row),
      ),
    });

    const rows = [
      ...personalRows,
      ...matchedMenuSetRows,
      ...frequentRowsWithCounts,
    ].sort((left, right) => {
      const leftScore = this.getChatUserMenuSearchMatchScore(
        left,
        keyword,
        searchName,
        canonicalName,
      );
      const rightScore = this.getChatUserMenuSearchMatchScore(
        right,
        keyword,
        searchName,
        canonicalName,
      );
      const leftRecordCount = Number(left.record_count) || 0;
      const rightRecordCount = Number(right.record_count) || 0;
      const leftSourcePriority = Number(left.source_priority) || 0;
      const rightSourcePriority = Number(right.source_priority) || 0;
      const leftNameLength = this.getChatUserMenuSearchDisplayName(left).length;
      const rightNameLength =
        this.getChatUserMenuSearchDisplayName(right).length;

      if (leftScore !== rightScore) {
        return leftScore - rightScore;
      }

      if (leftRecordCount !== rightRecordCount) {
        return rightRecordCount - leftRecordCount;
      }

      if (leftSourcePriority !== rightSourcePriority) {
        return leftSourcePriority - rightSourcePriority;
      }

      return leftNameLength - rightNameLength;
    });

    const names: string[] = [];
    const seenNames = new Set<string>();

    rows.forEach((row) => {
      if (names.length >= 3) {
        return;
      }

      const displayName = this.getChatUserMenuSearchDisplayName(row);
      const dedupeKey = normalizeMenuSearchName(displayName);

      if (!displayName || seenNames.has(dedupeKey)) {
        return;
      }

      names.push(displayName);
      seenNames.add(dedupeKey);
    });

    response.name = names;
    console.log('[CHAT_MENU_SEARCH_RESULT]', {
      userId: user.id,
      keyword,
      returnedNames: names,
      sortedCandidates: rows.slice(0, 10).map((row) => ({
        ...this.toChatUserMenuSearchDebugRow(row),
        matchScore: this.getChatUserMenuSearchMatchScore(
          row,
          keyword,
          searchName,
          canonicalName,
        ),
      })),
    });
    return response;
  }

  private toChatUserMenuSearchDebugRow(
    row: ChatUserMenuSearchRawRow,
  ): ChatUserMenuSearchDebugRow {
    return {
      id:
        row.source_type === 'set' ? `set:${row.menu_id}` : Number(row.menu_id),
      name: row.menu_name,
      displayName: this.getChatUserMenuSearchDisplayName(row),
      searchName: row.menu_search_name,
      canonicalName: row.menu_canonical_name,
      recordCount: Number(row.record_count) || 0,
      sourcePriority:
        row.source_priority === undefined
          ? undefined
          : Number(row.source_priority),
      sourceType: row.source_type ?? 'menu',
    };
  }

  private getChatUserMenuSearchDisplayName(
    row: ChatUserMenuSearchRawRow,
  ): string {
    return row.menu_display_name ?? stripPublicMenuSourcePrefix(row.menu_name);
  }

  private toChatUserMenuSearchSetDisplayName(setName: string): string {
    const trimmed = setName.trim();

    if (!trimmed) {
      return '';
    }

    return trimmed.endsWith('세트') ? trimmed : `${trimmed} 세트`;
  }

  private getChatUserMenuSearchMatchScore(
    row: ChatUserMenuSearchRawRow,
    keyword: string,
    searchName: string,
    canonicalName: string,
  ): number {
    const displayName = this.getChatUserMenuSearchDisplayName(row);
    const rowSearchName =
      row.menu_search_name ?? normalizeMenuSearchName(row.menu_name);
    const rowCanonicalName =
      row.menu_canonical_name ?? canonicalizeMenuSearchName(row.menu_name);
    const displaySearchName = normalizeMenuSearchName(displayName);
    const displayCanonicalName = canonicalizeMenuSearchName(displayName);

    if (
      displayName === keyword ||
      rowSearchName === searchName ||
      rowCanonicalName === canonicalName ||
      displaySearchName === searchName ||
      displayCanonicalName === canonicalName
    ) {
      return 0;
    }

    if (
      displayName.startsWith(keyword) ||
      rowSearchName.startsWith(searchName) ||
      rowCanonicalName.startsWith(canonicalName) ||
      displaySearchName.startsWith(searchName) ||
      displayCanonicalName.startsWith(canonicalName)
    ) {
      return 1;
    }

    if (
      displayName.includes(keyword) ||
      rowSearchName.includes(searchName) ||
      rowCanonicalName.includes(canonicalName) ||
      displaySearchName.includes(searchName) ||
      displayCanonicalName.includes(canonicalName)
    ) {
      return 2;
    }

    return 3;
  }

  async deleteMealRecordFromChat(
    user: UserEntity,
    chatMealRecordDeleteRequestDto: ChatMealRecordDeleteRequestDto,
  ): Promise<void> {
    const chatHistory = await this.getRequiredMealRecordChatHistory(
      user.id,
      chatMealRecordDeleteRequestDto.chat_id,
    );

    chatHistory.meal_record = null;

    await this.chatHistoryRepository.save(chatHistory);
  }

  private async getRequiredMealRecordChatHistory(
    userId: number,
    chatId: number,
  ): Promise<ChatHistoryEntity> {
    const chatHistory = await this.chatHistoryRepository.findOne({
      where: {
        id: chatId,
        user: { id: userId },
      },
    });

    if (!chatHistory) {
      throw new NotFoundException('Chat history not found');
    }

    const imageUrl = asNonEmptyString(chatHistory.response_payload?.image_url);
    const isTextMealRecordChat =
      chatHistory.response_payload?.chat_category === 'meal_record_parse';

    if (!imageUrl && !isTextMealRecordChat) {
      throw new BadRequestException(
        'meal record mode is available only for image or meal record chat',
      );
    }

    return chatHistory;
  }

  // 자연어 식사 기록(묶음 13)의 조립 흐름. 컨트롤러 POST /chat/meal-record/parse가 바로 부른다.
  // 묶음 11의 matchGenericMenuCandidatesToFeedbackMenus(벡터 매칭·#39 벡터 오류 대체)는 ChatGenericMenuMatcher로 부른다
  // (#50 결정 1: 묶음 11이 provider가 된 #59에서 ChatService에서 옮김).
  async parseMealRecordFromChatText(
    user: UserEntity,
    dto: ChatMealRecordParseRequestDto,
  ): Promise<ChatMealRecordParseResponseDto> {
    const text = dto.text.trim();
    const timing = this.chatGeminiCaller.createChatTimingLogger(
      'chat_meal_record_parse',
      {
        userId: user.id,
        inputLength: text.length,
      },
    );

    const parsedPlan = await this.generateMealRecordParsePlanWithGemini(text);
    timing.mark('gemini_meal_record_parse_completed', {
      parsedCount: parsedPlan.items.length,
      hasTime: parsedPlan.time !== null,
      hasDate: parsedPlan.date !== null,
    });

    const exactTextMenus = await this.findMealRecordMenusMentionedExactlyInText(
      user.id,
      text,
      parsedPlan.items.map((item) => item.name),
    );
    const usedExactTextMenuIds = new Set<number>();
    const parsedItemsWithCandidates = parsedPlan.items.map((item) => {
      const exactTextMenu = this.pickExactTextMenuForMealRecordItem(
        item,
        exactTextMenus,
        usedExactTextMenuIds,
      );
      const exactTextMenuName = exactTextMenu
        ? stripPublicMenuSourcePrefix(exactTextMenu.name)
        : null;

      return {
        item,
        candidateName: exactTextMenuName ?? item.name,
        originalName:
          exactTextMenuName && exactTextMenuName !== item.name
            ? item.name
            : null,
      };
    });
    const candidates = parsedItemsWithCandidates.map(
      ({ item, candidateName, originalName }) => ({
        name: candidateName,
        originalName,
        brand: item.brand,
        category: item.category,
      }),
    );
    const intent: ParsedChatIntent = {
      normalized_request: text,
      meal_time: parsedPlan.time,
      desired_brand: inferDominantValue(
        candidates.map((candidate) => candidate.brand),
      ),
      desired_category: inferDominantValue(
        candidates.map((candidate) => candidate.category),
      ),
      nutrition_focus: [],
      amount_preference: null,
      keywords: candidates.map((candidate) => candidate.name),
      include: emptyIntentConditionGroup(),
      exclude: emptyIntentConditionGroup(),
      nutrition_constraints: emptyNutritionConstraints(),
    };

    const matchedPairs =
      await this.chatGenericMenuMatcher.matchGenericMenuCandidatesToFeedbackMenus(
        user.id,
        candidates,
        intent,
        timing,
        { forceBestVectorMatch: true },
      );
    const quantitiesByName = new Map<string, number[]>();

    parsedItemsWithCandidates.forEach(({ item, candidateName }) => {
      const key = normalizeMenuMatchText(candidateName);
      const quantities = quantitiesByName.get(key) ?? [];
      quantities.push(item.quantityG);
      quantitiesByName.set(key, quantities);
    });

    const menuIds: number[] = [];
    const menuNames: string[] = [];
    const menuQuantities: number[] = [];
    const matchedMenus: Array<{
      input_menu_name: string;
      menu_id: number;
      menu_name: string;
      quantity_g: number;
    }> = [];

    matchedPairs.forEach((match) => {
      const key = normalizeMenuMatchText(match.inputMenuName);
      const quantities = quantitiesByName.get(key) ?? [];
      const quantity = quantities.shift();

      if (!quantity) {
        return;
      }

      menuIds.push(match.menu.id);
      menuNames.push(stripPublicMenuSourcePrefix(match.menu.name));
      menuQuantities.push(quantity);
      matchedMenus.push({
        input_menu_name: match.inputMenuName,
        menu_id: match.menu.id,
        menu_name: stripPublicMenuSourcePrefix(match.menu.name),
        quantity_g: quantity,
      });
    });

    timing.mark('meal_record_candidates_matched', {
      matchedCount: menuIds.length,
    });

    const response = new ChatMealRecordParseResponseDto();
    response.menu_ids = menuIds;
    response.menu_names = menuNames;
    response.menu_quantities = menuQuantities;

    if (parsedPlan.time !== null) {
      response.time = parsedPlan.time;
    }

    if (parsedPlan.date !== null) {
      response.date = parsedPlan.date;
    }

    const chatHistory = await this.chatConversationMemory.saveNewChatHistory(
      this.chatHistoryRepository.create({
        user,
        input_text: text,
        response_payload: {
          chat_category: 'meal_record_parse',
          intro_message: '식사 기록 후보를 정리했어.',
          meal_record_parse: {
            parsed_items: parsedPlan.items,
            matched_menus: matchedMenus,
            menu_ids: menuIds,
            menu_names: menuNames,
            menu_quantities: menuQuantities,
            ...(parsedPlan.time !== null ? { time: parsedPlan.time } : {}),
            ...(parsedPlan.date !== null ? { date: parsedPlan.date } : {}),
          },
        },
        meal_record: null,
      }),
    );

    response.chat_id = chatHistory.id;

    timing.end({ matchedCount: menuIds.length });
    return response;
  }

  async generateMealRecordParsePlanWithGemini(
    input: string,
  ): Promise<ChatMealRecordParsedPlan> {
    const currentDate = this.getKoreanDateString();
    const prompt = `
사용자 입력을 식사 기록용 JSON으로 정제해줘.
반드시 JSON object만 반환하고 코드펜스는 쓰지 마.

목표:
- 이 요청은 사용자가 식사 기록 모드를 켠 상태에서 보낸 입력이야
- "먹었어"라는 표현이 없어도 음식명이나 제품명을 나열하거나 "아침으로", "점심으로", "저녁으로", "간식으로", "야식으로"라고 적은 음식은 기록하려는 음식으로 보고 items에 넣어
- "라면이랑 계란", "저녁으로 샤브샤브, 간식으로 아몬드"처럼 짧게 나열한 입력도 기록 대상으로 해석해
- 사용자가 먹은 음식 또는 식사 기록 대상으로 명시한 음식만 items에 넣어
- 음식명은 우리 DB에서 찾기 쉬운 형태로 정제하되, 사용자가 구체적인 메뉴명/제품명을 말한 경우 최대한 원문 그대로 보존해
- 수량은 가능한 한 g 단위 중량으로 추정해 quantity_g에 넣어
- 입력에 끼니나 날짜가 명시된 경우에만 time/date를 채워

정제 규칙:
- "참외 1조각"처럼 조각/개/한입/조금 등으로 말하면 일반적인 섭취량을 g으로 합리적으로 추정해
- "밥 반공기"는 name을 "밥"으로, quantity_g는 약 105로 정제해
- "방울토마토 5개"처럼 개수만 있으면 일반적인 1개 중량을 반영해 g으로 변환해
- 조리법 없이 "계란 1개", "달걀 2개"처럼 단독 달걀과 개수만 적으면 name은 "삶은 달걀"로 정제해. "계란빵", "계란찜", "계란말이", "계란 후라이", "생계란"처럼 다른 음식이나 조리법이 명시된 경우에는 바꾸지 마
- "옥수수새우피자(L) 피자 반조각"처럼 구체 메뉴명과 수량이 함께 있으면 name은 "옥수수새우피자(L) 피자"처럼 메뉴명을 보존하고, "반조각"만 quantity_g로 분리해
- "(L)", "(R)", "(P)", "대", "중", "소"처럼 크기 표기가 메뉴명 일부로 보이면 name에서 제거하지 마
- "피자", "치킨", "버거"처럼 대표 음식명으로 축약하지 말고, 입력에 있는 구체 메뉴명/제품명/맛/조리명을 우선 유지해
- 브랜드/제품명이 명확하면 brand에 넣고, 아니면 null로 둬
- category는 명확할 때만 짧게 넣고, 애매하면 null로 둬
- "뭐 먹을까", "추천해줘", "먹어도 될까"처럼 음식 선택을 질문하거나 예시로만 언급한 음식은 제외해
- 한 입력에 여러 끼니가 섞여 있어 단일 time을 정할 수 없더라도 음식은 모두 items에 넣고 time만 null로 둬
- 메뉴명에는 중량, 개수, "반공기", "1조각", "반조각" 같은 수량 표현만 넣지 마

끼니 time 매핑:
- 0: 아침
- 1: 점심
- 2: 저녁
- 3: 간식
- 4: 야식
- 입력에 끼니 표현이 없으면 null

날짜:
- 오늘 기준 날짜는 ${currentDate}
- "오늘", "어제", "내일", "6월 20일"처럼 날짜 표현이 입력에 있을 때만 YYYY-MM-DD로 반환
- 날짜 표현이 없으면 null

반환 shape:
{
  "items": [
    {
      "name": "참외",
      "brand": null,
      "category": "과일",
      "quantity_g": 30
    }
  ],
  "time": 0 또는 1 또는 2 또는 3 또는 4 또는 null,
  "date": "YYYY-MM-DD" 또는 null
}

사용자 입력:
${input}
`.trim();

    let data = await this.chatGeminiCaller.callGeminiJson(prompt, {
      context: 'chat-meal-record-parse',
      timeoutMs: this.chatGeminiCaller.getGeminiTextTimeoutMs(),
      systemInstruction: CHAT_RESPONSE_SYSTEM_INSTRUCTION,
    });
    let rawItems = Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.foods)
        ? data.foods
        : [];

    if (rawItems.length === 0) {
      data = await this.chatGeminiCaller.callGeminiJson(
        `${prompt}\n\n보정 요청:\n이 입력은 식사 기록 모드에서 전달됐어. 과거형 "먹었어"가 없다는 이유만으로 items를 비우지 마. 사용자가 기록 대상으로 나열한 음식과 제품을 다시 빠짐없이 추출해. 단, 추천이나 섭취 가능 여부를 묻는 질문이면 빈 배열을 유지해.`,
        {
          context: 'chat-meal-record-parse-retry',
          timeoutMs: this.chatGeminiCaller.getGeminiTextTimeoutMs(),
          systemInstruction: CHAT_RESPONSE_SYSTEM_INSTRUCTION,
        },
      );
      rawItems = Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.foods)
          ? data.foods
          : [];
    }
    const items = rawItems
      .map((item) => this.normalizeMealRecordParsedItem(item))
      .filter((item): item is ChatMealRecordParsedItem => item !== null)
      .slice(0, 20);
    const parsedTime =
      data?.time === null || data?.time === undefined ? NaN : Number(data.time);
    const time = [0, 1, 2, 3, 4].includes(parsedTime) ? parsedTime : null;
    const rawDate = asNonEmptyString(data?.date);
    const date =
      rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;

    console.log('[CHAT] Gemini meal record parse plan', {
      items,
      time,
      date,
    });

    return { items, time, date };
  }

  private normalizeMealRecordParsedItem(
    item: unknown,
  ): ChatMealRecordParsedItem | null {
    if (!item || typeof item !== 'object') {
      return null;
    }

    const source = item as {
      name?: unknown;
      food_name?: unknown;
      brand?: unknown;
      category?: unknown;
      quantity_g?: unknown;
      quantityG?: unknown;
      weight?: unknown;
      grams?: unknown;
    };
    const rawName =
      asNonEmptyString(source.name) ?? asNonEmptyString(source.food_name);
    const normalizedName = normalizeGenericMenuCandidateName(rawName);
    const eggNormalizedName =
      this.normalizeStandaloneEggMealRecordName(normalizedName);
    const cornNormalizedName =
      this.normalizeGenericCornMealRecordName(eggNormalizedName);
    const name = this.normalizeGenericSaltMealRecordName(cornNormalizedName);
    const quantity =
      asNullableNumber(source.quantity_g) ??
      asNullableNumber(source.quantityG) ??
      asNullableNumber(source.weight) ??
      asNullableNumber(source.grams);

    if (!name || !isValidGenericMenuCandidateName(name)) {
      return null;
    }

    if (quantity === null || quantity <= 0) {
      return null;
    }

    return {
      name,
      brand: asNonEmptyString(source.brand),
      category: asNonEmptyString(source.category),
      quantityG: roundToOneDecimal(Math.min(quantity, 5000)),
    };
  }

  private normalizeStandaloneEggMealRecordName(
    name: string | null,
  ): string | null {
    if (!name) {
      return null;
    }

    const compactName = name.replace(/\s+/g, '');

    return /^(?:계란|달걀)(?:[0-9.]+개)?$/.test(compactName)
      ? '삶은 달걀'
      : name;
  }

  private normalizeGenericCornMealRecordName(
    name: string | null,
  ): string | null {
    if (!name) {
      return null;
    }

    const compactName = name.replace(/\s+/g, '');

    return /^(?:옥수수|찐옥수수|삶은옥수수)$/.test(compactName)
      ? '찐옥수수'
      : name;
  }

  private normalizeGenericSaltMealRecordName(
    name: string | null,
  ): string | null {
    if (!name) {
      return null;
    }

    return isGenericPlainSaltName(name) ? '정제염' : name;
  }

  // 타임존 묶음(#23의 17) 가운데 이 provider(식사 기록 파싱 프롬프트의 오늘 날짜)에서만 쓰는 함수.
  // #48 결정처럼 본문을 바꾸지 않고 ChatService에서 옮겼다. 타임존 코드라 요청 없이 고치지 않는다.
  private getKoreanDateString(date = new Date()): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const values = Object.fromEntries(
      parts
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, part.value]),
    );

    return `${values.year}-${values.month}-${values.day}`;
  }
}
