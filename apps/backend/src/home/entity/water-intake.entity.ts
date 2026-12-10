import { UserEntity } from '../../auth/entity/user/user.entity';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { autoDateTimeType } from '../../config/db-column-types';

// FK 이름은 마이그레이션(1782700000000-AddWaterTracking)이 만든 실제 이름이다(#80).
@Entity('water_intake')
@Index('UQ_water_intake_user_date', ['user', 'date'], { unique: true })
export class WaterIntakeEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ type: 'date', name: 'date', nullable: false })
  date: string;

  @Column({ type: 'int', name: 'amount_ml', nullable: false })
  amountMl: number;

  @ManyToOne(() => UserEntity, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_water_intake_user',
  })
  user: UserEntity;

  @CreateDateColumn({ ...autoDateTimeType(6), name: 'createdAt' })
  createdAt: Date;

  @UpdateDateColumn({ ...autoDateTimeType(6), name: 'updatedAt' })
  updatedAt: Date;
}
