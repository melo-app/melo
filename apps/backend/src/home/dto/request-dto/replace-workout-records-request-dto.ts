import { ApiProperty, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsNotEmpty,
  ValidateNested,
} from 'class-validator';
import { UpsertWorkoutRecordRequestDto } from './upsert-workout-record-request-dto';

export class ReplaceWorkoutRecordItemRequestDto extends OmitType(
  UpsertWorkoutRecordRequestDto,
  ['date'] as const,
) {}

export class ReplaceWorkoutRecordsRequestDto {
  @ApiProperty({
    type: String,
    description: '운동 기록 날짜',
    example: '2026-07-28',
  })
  @IsNotEmpty()
  @IsDateString()
  date: string;

  @ApiProperty({
    type: [ReplaceWorkoutRecordItemRequestDto],
    description: '그 날짜에 남길 운동 전체. 보낸 순서대로 저장한다',
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique((workout: ReplaceWorkoutRecordItemRequestDto) => {
    return workout?.workout_id;
  })
  @ValidateNested({ each: true })
  @Type(() => ReplaceWorkoutRecordItemRequestDto)
  workout_list: ReplaceWorkoutRecordItemRequestDto[];
}
