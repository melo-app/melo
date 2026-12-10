import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { UserSubscriptionEntity } from './user-subscription.entity';
import {
  autoDateTimeType,
  dateTimeType,
  varcharType,
} from '../../config/db-column-types';

export type SubscriptionCodeType =
  | 'TRIAL'
  | 'PAID'
  | 'PROMOTION'
  | 'ADMIN'
  | 'TUMBLBUG';
export type SubscriptionCodeStatus = 'ACTIVE' | 'USED' | 'EXPIRED' | 'REVOKED';

// 인덱스 이름은 마이그레이션(1780100000000-AddSubscriptionCodeTables)이 만든 실제 이름이다(#80).
@Entity({ name: 'subscription_code' })
@Index('IDX_subscription_code_code', ['code'], { unique: true })
export class SubscriptionCodeEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...varcharType(), name: 'code', nullable: false })
  code: string;

  @Column({
    ...varcharType(),
    name: 'type',
    nullable: false,
    default: 'PROMOTION',
  })
  type: SubscriptionCodeType;

  @Column({
    ...varcharType(),
    name: 'status',
    nullable: false,
    default: 'ACTIVE',
  })
  status: SubscriptionCodeStatus;

  @Column({ type: 'int', name: 'max_uses', nullable: false, default: 1 })
  max_uses: number;

  @Column({ type: 'int', name: 'used_count', nullable: false, default: 0 })
  used_count: number;

  @Column({ ...dateTimeType(), name: 'starts_at', nullable: true })
  starts_at: Date | null;

  @Column({ ...dateTimeType(), name: 'expires_at', nullable: true })
  expires_at: Date | null;

  @Column({ type: 'int', name: 'benefit_days', nullable: false, default: 30 })
  benefit_days: number;

  @CreateDateColumn({
    ...autoDateTimeType(),
    name: 'createdAt',
    nullable: false,
  })
  createdAt: Date;

  @OneToMany(
    () => UserSubscriptionEntity,
    (userSubscription) => userSubscription.subscriptionCode,
  )
  userSubscriptions: UserSubscriptionEntity[];
}
