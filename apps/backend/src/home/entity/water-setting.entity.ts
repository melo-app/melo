import { UserEntity } from '../../auth/entity/user/user.entity';
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { autoDateTimeType } from '../../config/db-column-types';

// FK 이름은 마이그레이션(1782700000000-AddWaterTracking)이 만든 실제 이름이다(#80).
// OneToOne이 만드는 userId unique의 실제 이름(UQ_water_setting_user)은 src/config/melo-naming-strategy.ts가 정한다.
@Entity('water_setting')
export class WaterSettingEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ type: 'int', name: 'cup_size_ml', nullable: false, default: 100 })
  cupSizeMl: number;

  @OneToOne(() => UserEntity, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_water_setting_user',
  })
  user: UserEntity;

  @CreateDateColumn({ ...autoDateTimeType(6), name: 'createdAt' })
  createdAt: Date;

  @UpdateDateColumn({ ...autoDateTimeType(6), name: 'updatedAt' })
  updatedAt: Date;
}
