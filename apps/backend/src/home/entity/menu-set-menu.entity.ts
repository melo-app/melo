import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { singleDecimalTransformer } from '../../utils/number.util';
import { MenuSetEntity } from './menu-set.entity';
import { MenuEntity } from './menu.entity';
import { floatType, tinyintType } from '../../config/db-column-types';

// 인덱스·FK 이름은 마이그레이션(1780900000000-AddMenuSetTables)이 만든 실제 이름이다(#80).
@Entity('menu_set_menu')
@Index('IDX_menu_set_menu_set_order', ['menuSet', 'sort_order'])
@Index('IDX_menu_set_menu_menu_id', ['menu'])
export class MenuSetMenuEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @ManyToOne(() => MenuSetEntity, (menuSet) => menuSet.setMenus, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'menuSetId',
    foreignKeyConstraintName: 'FK_menu_set_menu_set',
  })
  menuSet: MenuSetEntity;

  @ManyToOne(() => MenuEntity, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'menuId',
    foreignKeyConstraintName: 'FK_menu_set_menu_menu',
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

  @Column({
    type: 'int',
    name: 'sort_order',
    nullable: false,
    default: 0,
  })
  sort_order: number;
}
