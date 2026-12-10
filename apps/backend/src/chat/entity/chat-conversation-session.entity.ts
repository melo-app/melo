import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { UserEntity } from '../../auth/entity/user/user.entity';
import {
  autoDateTimeType,
  dateTimeType,
  textType,
  varcharType,
} from '../../config/db-column-types';

export enum ChatConversationSessionSummaryStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  COMPACTED = 'COMPACTED',
}

// 인덱스·FK 이름은 마이그레이션(1782500000000-AddChatConversationMemory)이 만든 실제 이름이다(#80).
@Entity('chat_conversation_session')
@Index('IDX_chat_conversation_session_user_last_message', [
  'userId',
  'lastMessageAt',
])
@Index('IDX_chat_conversation_session_user_summary_closed', [
  'userId',
  'summaryStatus',
  'closedAt',
])
@Index(
  'UQ_chat_conversation_session_user_first_history',
  ['userId', 'firstHistoryId'],
  { unique: true },
)
export class ChatConversationSessionEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ type: 'int', name: 'userId' })
  userId: number;

  // 마이그레이션이 만든 FK(user 삭제 시 함께 삭제)를 엔티티에 선언하려고 둔 관계다. 코드는 userId만 쓰고 이 필드를 읽지 않는다.
  @ManyToOne(() => UserEntity, {
    nullable: false,
    onDelete: 'CASCADE',
    onUpdate: 'CASCADE',
  })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_chat_conversation_session_user',
  })
  user?: UserEntity;

  @Column({ type: 'int', name: 'firstHistoryId' })
  firstHistoryId: number;

  @Column({ type: 'int', name: 'lastHistoryId' })
  lastHistoryId: number;

  @Column({ ...dateTimeType(), name: 'startedAt' })
  startedAt: Date;

  @Column({ ...dateTimeType(), name: 'lastMessageAt' })
  lastMessageAt: Date;

  @Column({ ...dateTimeType(), name: 'closedAt', nullable: true })
  closedAt: Date | null;

  @Column({ type: 'int', name: 'messageCount', default: 0 })
  messageCount: number;

  @Column({ type: 'int', name: 'summarizedMessageCount', default: 0 })
  summarizedMessageCount: number;

  @Column({ ...textType(), name: 'summary', nullable: true })
  summary: string | null;

  @Column({
    ...varcharType(20),
    name: 'summaryStatus',
    default: ChatConversationSessionSummaryStatus.PENDING,
  })
  summaryStatus: ChatConversationSessionSummaryStatus;

  @Column({ ...dateTimeType(), name: 'summaryUpdatedAt', nullable: true })
  summaryUpdatedAt: Date | null;

  @CreateDateColumn({ ...autoDateTimeType(), name: 'createdAt' })
  createdAt: Date;

  @UpdateDateColumn({ ...autoDateTimeType(), name: 'updatedAt' })
  updatedAt: Date;
}
