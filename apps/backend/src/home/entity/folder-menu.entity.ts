import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { singleDecimalTransformer } from '../../utils/number.util';
import { FolderEntity } from './folder.entity';
import { MenuEntity } from './menu.entity';
import { floatType, tinyintType } from '../../config/db-column-types';

// 인덱스·FK 이름은 마이그레이션(1780800000000-AddFolderTables)이 만든 실제 이름이다(#80).
@Entity('folder_menu')
@Index('IDX_folder_menu_folder_order', ['folder', 'sort_order'])
@Index('IDX_folder_menu_menu_id', ['menu'])
export class FolderMenuEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @ManyToOne(() => FolderEntity, (folder) => folder.folderMenus, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'folderId',
    foreignKeyConstraintName: 'FK_folder_menu_folder',
  })
  folder: FolderEntity;

  @ManyToOne(() => MenuEntity, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({
    name: 'menuId',
    foreignKeyConstraintName: 'FK_folder_menu_menu',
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
