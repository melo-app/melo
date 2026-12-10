import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  OneToOne,
  JoinColumn,
} from 'typeorm';
import { UserEntity } from './user.entity';
import { singleDecimalTransformer } from '../../../utils/number.util';
import {
  floatType,
  jsonType,
  tinyintType,
  varcharType,
} from '../../../config/db-column-types';

@Entity('user_info')
export class UserInfoEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...tinyintType(), name: 'gender', nullable: false })
  gender: number;

  @Column({ type: 'int', name: 'birthYear', nullable: false })
  birthYear: number;

  @Column({
    ...floatType(),
    name: 'height',
    nullable: false,
    transformer: singleDecimalTransformer,
  })
  height: number;

  @Column({
    ...floatType(),
    name: 'weight',
    nullable: false,
    transformer: singleDecimalTransformer,
  })
  weight: number;

  @Column({ ...tinyintType(), name: 'activity', nullable: false })
  activity: number;

  @Column({ ...tinyintType(), name: 'goal', nullable: false })
  goal: number;

  @Column({
    ...floatType(),
    name: 'target_weight',
    nullable: false,
    transformer: singleDecimalTransformer,
  })
  target_weight: number;

  @Column({ type: 'int', name: 'target_calories', nullable: false })
  target_calories: number;

  @Column({ ...jsonType(), name: 'target_ratio', nullable: false })
  target_ratio: number[];

  @Column({ ...varcharType(), name: 'subCode', nullable: true })
  subCode: string;

  @Column({ ...jsonType(), name: 'diet_management_status', nullable: true })
  diet_management_status: number[];

  @Column({ type: 'int', name: 'persona_type', nullable: true })
  persona_type: number;

  @Column({ type: 'int', name: 'eating_out_freq_weekly', nullable: true })
  eating_out_freq_weekly: number;

  @Column({ type: 'int', name: 'job_type', nullable: true })
  job_type: number;

  @Column({ type: 'int', name: 'lunch_location', nullable: true })
  lunch_location: number | null;

  @OneToOne(() => UserEntity, (user) => user.userInfo, {
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'userId' })
  user: UserEntity;
}
