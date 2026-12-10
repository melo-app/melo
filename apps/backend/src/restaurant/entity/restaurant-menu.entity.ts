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
import { RestaurantEntity } from './restaurant.entity';
import {
  autoDateTimeType,
  charType,
  tinyintType,
  varcharType,
} from '../../config/db-column-types';

// 인덱스·FK 이름은 마이그레이션(1782900000000-AddRestaurantCatalog)이 만든 실제 이름이다(#80).
@Entity('restaurant_menu')
@Index('IDX_restaurant_menu_restaurant', ['restaurantId'])
@Index('IDX_restaurant_menu_category', ['menuCategory'])
@Index('UQ_restaurant_menu_source_key', ['sourceKey'], { unique: true })
export class RestaurantMenuEntity {
  @PrimaryGeneratedColumn({ type: 'int' })
  id: number;

  @Column({ type: 'int', name: 'restaurant_id' })
  restaurantId: number;

  @ManyToOne(() => RestaurantEntity, (restaurant) => restaurant.menus, {
    onDelete: 'CASCADE',
    onUpdate: 'CASCADE',
  })
  @JoinColumn({
    name: 'restaurant_id',
    foreignKeyConstraintName: 'FK_restaurant_menu_restaurant',
  })
  restaurant: RestaurantEntity;

  @Column({ ...varcharType(255) })
  name: string;

  @Column({ ...varcharType(100), name: 'menu_category', nullable: true })
  menuCategory: string | null;

  @Column({ ...tinyintType() })
  unit: number;

  @Column({ type: 'decimal', precision: 12, scale: 3, nullable: true })
  weight: number | null;

  @Column({ ...varcharType(50), name: 'unit_quantity' })
  unitQuantity: string;

  @Column({ type: 'decimal', precision: 12, scale: 3 })
  calories: number;

  @Column({ type: 'decimal', precision: 12, scale: 3, nullable: true })
  carbs: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 3, nullable: true })
  sugars: number | null;

  @Column({
    type: 'decimal',
    precision: 12,
    scale: 3,
    name: 'sugar_alcohol',
    nullable: true,
  })
  sugarAlcohol: number | null;

  @Column({
    type: 'decimal',
    precision: 12,
    scale: 3,
    name: 'dietary_fiber',
    nullable: true,
  })
  dietaryFiber: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 3, nullable: true })
  protein: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 3, nullable: true })
  fat: number | null;

  @Column({
    type: 'decimal',
    precision: 12,
    scale: 3,
    name: 'sat_fat',
    nullable: true,
  })
  satFat: number | null;

  @Column({
    type: 'decimal',
    precision: 12,
    scale: 3,
    name: 'trans_fat',
    nullable: true,
  })
  transFat: number | null;

  @Column({
    type: 'decimal',
    precision: 12,
    scale: 3,
    name: 'unsat_fat',
    nullable: true,
  })
  unsatFat: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 3, nullable: true })
  sodium: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 3, nullable: true })
  caffeine: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 3, nullable: true })
  potassium: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 3, nullable: true })
  cholesterol: number | null;

  @Column({ type: 'decimal', precision: 12, scale: 3, nullable: true })
  alcohol: number | null;

  @Column({ ...charType(64), name: 'source_key' })
  sourceKey: string;

  @CreateDateColumn({ ...autoDateTimeType(6) })
  createdAt: Date;

  @UpdateDateColumn({ ...autoDateTimeType(6) })
  updatedAt: Date;
}
