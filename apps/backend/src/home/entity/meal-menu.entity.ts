import { Entity, PrimaryGeneratedColumn, Column, ManyToOne } from 'typeorm';
import { MealEntity } from './meal.entity';
import { MenuEntity } from './menu.entity';
import { singleDecimalTransformer } from '../../utils/number.util';
import {
  floatType,
  postgresOnlyIndex,
  tinyintType,
} from '../../config/db-column-types';

@Entity('meal_menu')
@postgresOnlyIndex('IDX_meal_menu_meal_id', ['meal'])
@postgresOnlyIndex('IDX_meal_menu_menu_id', ['menu'])
export class MealMenuEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @ManyToOne(() => MealEntity, (meal) => meal.mealMenus, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  meal: MealEntity;

  @ManyToOne(() => MenuEntity, (menu) => menu.mealMenus, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  menu: MenuEntity;

  @Column({
    ...floatType(),
    name: 'quantity',
    nullable: false,
    transformer: singleDecimalTransformer,
  })
  quantity: number;

  @Column({
    ...tinyintType(),
    name: 'menu_input_mode',
    nullable: false,
    default: 0,
  })
  menu_input_mode: number;
}
