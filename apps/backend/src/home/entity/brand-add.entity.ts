import { UserEntity } from '../../auth/entity/user/user.entity';
import { Entity, PrimaryGeneratedColumn, Column, ManyToOne } from 'typeorm';
import { postgresOnlyIndex, varcharType } from '../../config/db-column-types';

@Entity('brand_add')
@postgresOnlyIndex('IDX_brand_add_user_id', ['user'])
export class BrandAddEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...varcharType(), name: 'brand', nullable: false })
  brand: string;

  @ManyToOne(() => UserEntity, (user) => user.brand_add, {
    eager: true,
    nullable: true,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  user: UserEntity;
}
