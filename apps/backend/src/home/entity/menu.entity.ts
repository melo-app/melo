import { UserEntity } from '../../auth/entity/user/user.entity';
import {
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  OneToMany,
} from 'typeorm';
import { MealMenuEntity } from './meal-menu.entity';
import { singleDecimalTransformer } from '../../utils/number.util';
import {
  floatType,
  postgresOnlyIndex,
  tinyintType,
  varcharType,
} from '../../config/db-column-types';

// 인덱스 이름은 마이그레이션(1780500000000-AddMenuSearchColumns)이 만든 실제 이름이다(#80).
@Entity('menu')
@Index('IDX_menu_search_name', ['search_name'])
@Index('IDX_menu_canonical_name', ['canonical_name'])
@postgresOnlyIndex('IDX_menu_user_id', ['user'])
export class MenuEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...tinyintType(), name: 'data_source', nullable: false })
  data_source: number;

  @Column({ ...tinyintType(), name: 'is_deleted', nullable: false, default: 0 })
  is_deleted: number;

  @Column({ ...varcharType(), name: 'name', nullable: false })
  name: string;

  @Column({ ...varcharType(), name: 'search_name', nullable: true })
  search_name: string | null;

  @Column({ ...varcharType(), name: 'canonical_name', nullable: true })
  canonical_name: string | null;

  @Column({ ...varcharType(), name: 'brand', nullable: true })
  brand: string;

  @Column({ ...varcharType(), name: 'category', nullable: true })
  category: string;

  @Column({ ...tinyintType(), name: 'unit', nullable: false })
  unit: number;

  @Column({
    ...floatType(),
    name: 'weight',
    nullable: false,
    transformer: singleDecimalTransformer,
  })
  weight: number;

  @Column({ ...varcharType(), name: 'unit_quantity', nullable: false })
  unit_quantity: string;

  @Column({
    ...floatType(),
    name: 'calories',
    nullable: false,
    transformer: singleDecimalTransformer,
  })
  calories: number;

  @Column({
    ...floatType(),
    name: 'carbs',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  carbs: number;

  @Column({
    ...floatType(),
    name: 'sugars',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  sugars: number;

  @Column({
    ...floatType(),
    name: 'sugar_alchol',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  sugar_alchol: number;

  @Column({
    ...floatType(),
    name: 'dietary_fiber',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  dietary_fiber: number;

  @Column({
    ...floatType(),
    name: 'protein',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  protein: number;

  @Column({
    ...floatType(),
    name: 'fat',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  fat: number;

  @Column({
    ...floatType(),
    name: 'sat_fat',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  sat_fat: number;

  @Column({
    ...floatType(),
    name: 'trans_fat',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  trans_fat: number;

  @Column({
    ...floatType(),
    name: 'un_sat_fat',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  un_sat_fat: number;

  @Column({
    ...floatType(),
    name: 'sodium',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  sodium: number;

  @Column({
    ...floatType(),
    name: 'caffeine',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  caffeine: number;

  @Column({
    ...floatType(),
    name: 'potassium',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  potassium: number;

  @Column({
    ...floatType(),
    name: 'cholesterol',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  cholesterol: number;

  @Column({
    ...floatType(),
    name: 'alcohol',
    nullable: true,
    transformer: singleDecimalTransformer,
  })
  alcohol: number;

  @OneToMany(() => MealMenuEntity, (mealMenu) => mealMenu.menu, {
    nullable: true,
    cascade: true,
  })
  mealMenus: MealMenuEntity[];

  @ManyToOne(() => UserEntity, (user) => user.registered_menu, {
    eager: true,
    nullable: true,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  user: UserEntity;
}
