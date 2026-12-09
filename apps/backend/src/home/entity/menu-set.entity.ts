import { UserEntity } from '../../auth/entity/user/user.entity';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { MenuSetMenuEntity } from './menu-set-menu.entity';
import { autoDateTimeType, varcharType } from '../../config/db-column-types';

// 인덱스·FK 이름은 마이그레이션(1780900000000-AddMenuSetTables)이 만든 실제 이름이다(#80).
@Entity('menu_set')
@Index('IDX_menu_set_user_id_id', ['user', 'id'])
export class MenuSetEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...varcharType(255), name: 'name', nullable: false })
  name: string;

  @CreateDateColumn({ ...autoDateTimeType(6), name: 'createdAt' })
  createdAt: Date;

  @UpdateDateColumn({ ...autoDateTimeType(6), name: 'updatedAt' })
  updatedAt: Date;

  @ManyToOne(() => UserEntity, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'userId', foreignKeyConstraintName: 'FK_menu_set_user' })
  user: UserEntity;

  @OneToMany(() => MenuSetMenuEntity, (setMenu) => setMenu.menuSet, {
    cascade: true,
  })
  setMenus: MenuSetMenuEntity[];
}
