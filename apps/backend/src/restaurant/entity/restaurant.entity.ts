import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { RestaurantMenuEntity } from './restaurant-menu.entity';
import { autoDateTimeType, varcharType } from '../../config/db-column-types';

// 인덱스 이름은 마이그레이션(1782900000000-AddRestaurantCatalog)이 만든 실제 이름이다(#80).
@Entity('restaurant')
@Index('UQ_restaurant_name', ['name'], { unique: true })
@Index('IDX_restaurant_normalized_name', ['normalizedName'])
export class RestaurantEntity {
  @PrimaryGeneratedColumn({ type: 'int' })
  id: number;

  @Column({ ...varcharType(255) })
  name: string;

  @Column({ ...varcharType(255), name: 'normalized_name' })
  normalizedName: string;

  @Column({ ...varcharType(50), nullable: true })
  category: string | null;

  @OneToMany(() => RestaurantMenuEntity, (menu) => menu.restaurant)
  menus: RestaurantMenuEntity[];

  @CreateDateColumn({ ...autoDateTimeType(6) })
  createdAt: Date;

  @UpdateDateColumn({ ...autoDateTimeType(6) })
  updatedAt: Date;
}
