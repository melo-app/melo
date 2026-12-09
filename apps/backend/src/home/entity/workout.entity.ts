import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { WorkoutRecordEntity } from './workout-record.entity';
import {
  autoDateTimeType,
  floatType,
  varcharType,
} from '../../config/db-column-types';

export type WorkoutType = 'cardio' | 'weight';

// 인덱스 이름은 마이그레이션(1781000000000-AddWorkoutTables)이 만든 실제 이름이다(#80).
@Entity('workout')
@Index('IDX_workout_name', ['name'])
@Index('IDX_workout_type_id', ['workout_type', 'id'])
export class WorkoutEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...varcharType(255), name: 'name', nullable: false })
  name: string;

  @Column({ ...varcharType(), name: 'image', nullable: true })
  image: string | null;

  @Column({ ...varcharType(), name: 'gif', nullable: true })
  gif: string | null;

  @Column({ ...varcharType(20), name: 'workout_type', nullable: false })
  workout_type: WorkoutType;

  @Column({ ...floatType(), name: 'met', nullable: true })
  met: number | null;

  @Column({ ...varcharType(20), name: 'body_part_major', nullable: true })
  body_part_major: string | null;

  @Column({ type: 'simple-json', name: 'body_part_minor', nullable: true })
  body_part_minor: string[] | null;

  @Column({ ...varcharType(30), name: 'equipment_category', nullable: true })
  equipment_category: string | null;

  @Column({ ...varcharType(255), name: 'equipment_detail', nullable: true })
  equipment_detail: string | null;

  @Column({
    ...varcharType(255),
    name: 'equipment_original_detail',
    nullable: true,
  })
  equipment_original_detail: string | null;

  @CreateDateColumn({ ...autoDateTimeType(6), name: 'createdAt' })
  createdAt: Date;

  @UpdateDateColumn({ ...autoDateTimeType(6), name: 'updatedAt' })
  updatedAt: Date;

  @OneToMany(() => WorkoutRecordEntity, (record) => record.workout)
  records: WorkoutRecordEntity[];
}
