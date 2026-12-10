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
} from '../../config/db-column-types';

// 인덱스·FK 이름은 마이그레이션(1782500000000-AddChatConversationMemory)이 만든 실제 이름이다(#80).
@Entity('chat_user_memory')
@Index('UQ_chat_user_memory_user', ['userId'], { unique: true })
export class ChatUserMemoryEntity {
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
    foreignKeyConstraintName: 'FK_chat_user_memory_user',
  })
  user?: UserEntity;

  @Column({ ...textType(), name: 'profileTraits', nullable: true })
  profileTraits: string | null;

  @Column({ ...dateTimeType(), name: 'lastCompactedAt', nullable: true })
  lastCompactedAt: Date | null;

  @CreateDateColumn({ ...autoDateTimeType(), name: 'createdAt' })
  createdAt: Date;

  @UpdateDateColumn({ ...autoDateTimeType(), name: 'updatedAt' })
  updatedAt: Date;
}
