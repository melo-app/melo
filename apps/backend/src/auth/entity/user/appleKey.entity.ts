import {
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { UserEntity } from './user.entity';
import { varcharType } from '../../../config/db-column-types';

@Entity({ name: 'apple_key' })
export class AppleKeyEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...varcharType(), name: 'appleid', nullable: false, unique: true })
  appleId: string;

  @Column({
    ...varcharType(),
    name: 'appleRefreshToken',
    nullable: false,
    unique: true,
  })
  appleRefreshToken: string;

  @OneToOne(() => UserEntity, (user) => user.appleKey, {
    nullable: false,
    onDelete: 'CASCADE',
    onUpdate: 'CASCADE',
  })
  @JoinColumn({ name: 'userId' })
  user: UserEntity;
}
