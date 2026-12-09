import { UserEntity } from '../../auth/entity/user/user.entity';
import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import {
  autoDateTimeType,
  postgresOnlyIndex,
  textType,
  varcharType,
} from '../../config/db-column-types';

@Entity('inquiry')
@postgresOnlyIndex('IDX_inquiry_user_id', ['user'])
export class InquiryEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...textType(), name: 'content', nullable: false })
  content: string;

  @Column({ ...varcharType(50), name: 'app_version', nullable: true })
  app_version: string | null;

  @Column({ ...varcharType(50), name: 'os_name', nullable: true })
  os_name: string | null;

  @Column({ ...varcharType(50), name: 'os_version', nullable: true })
  os_version: string | null;

  @CreateDateColumn({
    ...autoDateTimeType(),
    name: 'createdAt',
    nullable: false,
  })
  createdAt: Date;

  @ManyToOne(() => UserEntity, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  user: UserEntity;
}
