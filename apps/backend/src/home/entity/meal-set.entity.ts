import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { MealEntity } from './meal.entity';
import { MenuSetEntity } from './menu-set.entity';

// 인덱스·FK 이름은 마이그레이션(1780900000000-AddMenuSetTables)이 만든 실제 이름이다(#80).
@Entity('meal_set')
@Index('IDX_meal_set_meal_order', ['meal', 'sort_order'])
@Index('IDX_meal_set_set_id', ['menuSet'])
export class MealSetEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @ManyToOne(() => MealEntity, (meal) => meal.mealSets, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'mealId', foreignKeyConstraintName: 'FK_meal_set_meal' })
  meal: MealEntity;

  @ManyToOne(() => MenuSetEntity, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'menuSetId',
    foreignKeyConstraintName: 'FK_meal_set_menu_set',
  })
  menuSet: MenuSetEntity;

  @Column({
    type: 'int',
    name: 'sort_order',
    nullable: false,
    default: 0,
  })
  sort_order: number;
}
