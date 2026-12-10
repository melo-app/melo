import { UserEntity } from '../../auth/entity/user/user.entity';
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  OneToMany,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';
import { MealMenuEntity } from './meal-menu.entity';
import { MealSetEntity } from './meal-set.entity';
import {
  autoDateTimeType,
  dateTimeType,
  tinyintType,
  varcharType,
} from '../../config/db-column-types';

@Entity('meal')
@Index('UQ_meal_user_date_time', ['user', 'date', 'time'], { unique: true })
export class MealEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...dateTimeType(), name: 'date', nullable: false })
  date: Date;

  @Column({ ...tinyintType(), name: 'time', nullable: false })
  time: number;

  @Column({ ...varcharType(5), name: 'mealTime', nullable: true })
  mealTime: string;

  @Column({ ...varcharType(), name: 'image', nullable: true })
  image: string;

  @CreateDateColumn({ ...autoDateTimeType(6), name: 'createdAt' })
  createdAt: Date;

  @UpdateDateColumn({ ...autoDateTimeType(6), name: 'updatedAt' })
  updatedAt: Date;

  @OneToMany(() => MealMenuEntity, (mealMenu) => mealMenu.meal, {
    nullable: false,
    cascade: true,
  })
  mealMenus: MealMenuEntity[];

  @OneToMany(() => MealSetEntity, (mealSet) => mealSet.meal, {
    nullable: true,
    cascade: true,
  })
  mealSets: MealSetEntity[];

  @ManyToOne(() => UserEntity, (user) => user.meal, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  user: UserEntity;
}
