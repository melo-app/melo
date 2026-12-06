import { ApiProperty } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';

export class WeightStepsResponseDto {
  @ApiProperty({
    type: Number,
    description: '체중 값(기록이 없으면 null)',
    example: 57.6,
    nullable: true,
  })
  @IsOptional()
  weight: number = null;

  @ApiProperty({
    type: Number,
    description: '걸음 수(기록이 없으면 null)',
    example: 1600,
    nullable: true,
  })
  @IsOptional()
  steps: number = null;

  constructor(weight: number, steps: number) {
    this.weight = weight;
    this.steps = steps;
  }
}
