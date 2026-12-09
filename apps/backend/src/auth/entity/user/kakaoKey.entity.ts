import {
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { UserEntity } from './user.entity';
import { varcharType } from '../../../config/db-column-types';

@Entity({ name: 'kakao_key' })
export class KakaoKeyEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...varcharType(), name: 'kakaoId', nullable: false, unique: true })
  kakaoId: string;

  @OneToOne(() => UserEntity, (user) => user.kakaoKey, {
    nullable: false,
    onDelete: 'CASCADE',
    onUpdate: 'CASCADE',
  })
  @JoinColumn({ name: 'userId' })
  user: UserEntity;
}
