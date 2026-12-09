import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  CreateDateColumn,
} from 'typeorm';
import { UserEntity } from './user.entity';
import { singleDecimalTransformer } from '../../../utils/number.util';
import {
  autoDateTimeType,
  floatType,
  jsonType,
  postgresOnlyIndex,
  tinyintType,
} from '../../../config/db-column-types';

@Entity('user_goal')
@postgresOnlyIndex('IDX_user_goal_user_id', ['user'])
export class UserGoalEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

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

  @CreateDateColumn({
    ...autoDateTimeType(),
    name: 'createdAt',
    nullable: false,
  })
  createdAt: Date;

  @ManyToOne(() => UserEntity, (user) => user.userGoals, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  user: UserEntity;
}
