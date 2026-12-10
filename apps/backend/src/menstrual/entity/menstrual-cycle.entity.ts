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
import { MenstrualRecordEntity } from './menstrual-record.entity';
import { autoDateTimeType } from '../../config/db-column-types';

// FK 이름은 마이그레이션(1782600000000-AddMenstrualRecords)이 만든 실제 이름이다(#80).
@Entity('menstrual_cycle')
@Index('IDX_menstrual_cycle_user_start', ['user', 'startDate'])
export class MenstrualCycleEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ type: 'date', name: 'start_date' })
  startDate: string;

  @Column({ type: 'date', name: 'end_date' })
  endDate: string;

  @Column({ type: 'boolean', name: 'is_end', default: false })
  isEnd: boolean;

  @ManyToOne(() => UserEntity, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_menstrual_cycle_user',
  })
  user: UserEntity;

  @OneToMany(() => MenstrualRecordEntity, (record) => record.cycle, {
    cascade: true,
  })
  records: MenstrualRecordEntity[];

  @CreateDateColumn({ ...autoDateTimeType(6), name: 'createdAt' })
  createdAt: Date;

  @UpdateDateColumn({ ...autoDateTimeType(6), name: 'updatedAt' })
  updatedAt: Date;
}
