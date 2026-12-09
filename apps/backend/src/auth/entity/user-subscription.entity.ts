import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { UserEntity } from './user/user.entity';
import { SubscriptionCodeEntity } from './subscription-code.entity';
import {
  autoDateTimeType,
  dateTimeType,
  postgresOnlyIndex,
  varcharType,
} from '../../config/db-column-types';

export type UserSubscriptionStatus = 'ACTIVE' | 'EXPIRED' | 'CANCELED';

// 인덱스·FK 이름은 마이그레이션(1780100000000-AddSubscriptionCodeTables)이 만든 실제 이름이다(#80).
@Entity({ name: 'user_subscription' })
@Index('IDX_user_subscription_user_code', ['user', 'subscriptionCode'], {
  unique: true,
})
@Index('IDX_user_subscription_user_status_expires', [
  'user',
  'status',
  'expires_at',
])
@postgresOnlyIndex('IDX_user_subscription_code_id', ['subscriptionCode'])
export class UserSubscriptionEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({
    ...varcharType(),
    name: 'status',
    nullable: false,
    default: 'ACTIVE',
  })
  status: UserSubscriptionStatus;

  @Column({ ...dateTimeType(), name: 'starts_at', nullable: false })
  starts_at: Date;

  @Column({ ...dateTimeType(), name: 'expires_at', nullable: false })
  expires_at: Date;

  @CreateDateColumn({
    ...autoDateTimeType(),
    name: 'createdAt',
    nullable: false,
  })
  createdAt: Date;

  @ManyToOne(() => UserEntity, {
    nullable: false,
    onDelete: 'CASCADE',
    onUpdate: 'CASCADE',
  })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_user_subscription_user',
  })
  user: UserEntity;

  @ManyToOne(
    () => SubscriptionCodeEntity,
    (subscriptionCode) => subscriptionCode.userSubscriptions,
    {
      nullable: false,
      onDelete: 'RESTRICT',
      onUpdate: 'CASCADE',
    },
  )
  @JoinColumn({
    name: 'subscriptionCodeId',
    foreignKeyConstraintName: 'FK_user_subscription_code',
  })
  subscriptionCode: SubscriptionCodeEntity;
}
