import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  CreateDateColumn,
} from 'typeorm';
import { UserEntity } from './user/user.entity';
import {
  autoDateTimeType,
  dateTimeType,
  postgresOnlyIndex,
  varcharType,
} from '../../config/db-column-types';

@Entity('refresh_token')
@postgresOnlyIndex('IDX_refresh_token_user_id', ['user'])
export class RefreshTokenEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...varcharType(512), name: 'token', unique: true, nullable: false })
  token: string;

  @CreateDateColumn({
    ...autoDateTimeType(),
    name: 'createdAt',
    nullable: false,
  })
  createdAt: Date;

  @Column({ ...dateTimeType(), name: 'expiresAt', nullable: false })
  expiresAt: Date;

  @ManyToOne(() => UserEntity, (user) => user.refreshTokens, {
    eager: true,
    nullable: true,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  user: UserEntity;
}
