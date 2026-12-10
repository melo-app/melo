import { UserEntity } from '../../auth/entity/user/user.entity';
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  Index,
} from 'typeorm';
import { singleDecimalTransformer } from '../../utils/number.util';
import { dateTimeType, floatType } from '../../config/db-column-types';

@Entity('weight_steps')
@Index('UQ_weight_steps_user_date', ['user', 'date'], { unique: true })
export class WeightStepsEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...dateTimeType(), name: 'date', nullable: false })
  date: Date;

  @Column({
    ...floatType(),
    name: 'weight',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  weight: number;

  @Column({
    ...floatType(),
    name: 'steps',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  steps: number;

  @ManyToOne(() => UserEntity, (user) => user.weight_steps, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  user: UserEntity;
}
