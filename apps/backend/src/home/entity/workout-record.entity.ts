import { UserEntity } from '../../auth/entity/user/user.entity';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { singleDecimalTransformer } from '../../utils/number.util';
import { WorkoutEntity, WorkoutType } from './workout.entity';
import { WorkoutRecordSetEntity } from './workout-record-set.entity';
import {
  autoDateTimeType,
  floatType,
  tinyintType,
  varcharType,
} from '../../config/db-column-types';

@Entity('workout_record')
// 1781000000000-AddWorkoutTables에서 이미 만든 UNIQUE 인덱스를 엔티티에 반영한다.
@Index('IDX_workout_record_user_date_workout', ['user', 'date', 'workout'], {
  unique: true,
})
// 아래 인덱스·FK 이름도 마이그레이션(1781000000000-AddWorkoutTables)이 만든 실제 이름이다(#80).
@Index('IDX_workout_record_user_date', ['user', 'date'])
@Index('IDX_workout_record_workout_id', ['workout'])
export class WorkoutRecordEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ type: 'date', name: 'date', nullable: false })
  date: string;

  @Column({
    ...floatType(),
    name: 'workout_duration',
    nullable: false,
    transformer: singleDecimalTransformer,
  })
  workout_duration: number;

  @Column({
    ...floatType(),
    name: 'burned_calories',
    nullable: false,
    transformer: singleDecimalTransformer,
  })
  burned_calories: number;

  @Column({ ...varcharType(20), name: 'workout_type', nullable: false })
  workout_type: WorkoutType;

  @Column({ ...tinyintType(), name: 'intensity', nullable: true })
  intensity: number | null;

  @CreateDateColumn({ ...autoDateTimeType(6), name: 'createdAt' })
  createdAt: Date;

  @UpdateDateColumn({ ...autoDateTimeType(6), name: 'updatedAt' })
  updatedAt: Date;

  @ManyToOne(() => UserEntity, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_workout_record_user',
  })
  user: UserEntity;

  @ManyToOne(() => WorkoutEntity, (workout) => workout.records, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'workoutId',
    foreignKeyConstraintName: 'FK_workout_record_workout',
  })
  workout: WorkoutEntity;

  @OneToMany(() => WorkoutRecordSetEntity, (set) => set.workoutRecord, {
    cascade: true,
  })
  setList: WorkoutRecordSetEntity[];
}
