import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { singleDecimalTransformer } from '../../utils/number.util';
import { WorkoutRecordEntity } from './workout-record.entity';
import { floatType } from '../../config/db-column-types';

// 인덱스·FK 이름은 마이그레이션(1781000000000-AddWorkoutTables)이 만든 실제 이름이다(#80).
@Entity('workout_record_set')
@Index('IDX_workout_record_set_record_order', ['workoutRecord', 'set_order'])
export class WorkoutRecordSetEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ type: 'int', name: 'set_order', nullable: false })
  set_order: number;

  @Column({
    ...floatType(),
    name: 'weight',
    nullable: false,
    transformer: singleDecimalTransformer,
  })
  weight: number;

  @Column({ type: 'int', name: 'reps', nullable: false })
  reps: number;

  @ManyToOne(() => WorkoutRecordEntity, (record) => record.setList, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'workoutRecordId',
    foreignKeyConstraintName: 'FK_workout_record_set_record',
  })
  workoutRecord: WorkoutRecordEntity;
}
