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
  jsonType,
  postgresOnlyIndex,
  varcharType,
} from '../../config/db-column-types';

export type ChatMealRecord = {
  time: number;
  menu_ids: number[];
  menu_quantities: number[];
  menu_input_modes: number[];
};

@Entity('chat_history')
@postgresOnlyIndex('IDX_chat_history_user_id', ['user'])
export class ChatHistoryEntity {
  @PrimaryGeneratedColumn({ type: 'int', name: 'id' })
  id: number;

  @Column({ ...varcharType(1000), name: 'input_text', nullable: false })
  input_text: string;

  @Column({ ...jsonType(), name: 'response_payload', nullable: false })
  response_payload: Record<string, any>;

  @Column({ ...jsonType(), name: 'meal_record', nullable: true })
  meal_record: ChatMealRecord | null;

  @CreateDateColumn({
    ...autoDateTimeType(),
    name: 'createdAt',
    nullable: false,
  })
  createdAt: Date;

  @ManyToOne(() => UserEntity, (user) => user.chat_histories, {
    eager: true,
    nullable: false,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  })
  user: UserEntity;
}
