import { Entity, OneToMany, PrimaryColumn } from 'typeorm';
import { UserEntity } from './user.entity';
import { varcharType } from '../../../config/db-column-types';

export type TPlatform = 'KAKAO' | 'APPLE' | 'LOCAL';

@Entity({ name: 'sign_with' })
export class SignWithEntity {
  @PrimaryColumn({ ...varcharType(), name: 'platform' })
  platform: TPlatform;

  @OneToMany(() => UserEntity, (user) => user.signWith, {
    nullable: true,
    cascade: true,
  })
  users: UserEntity[];
}
