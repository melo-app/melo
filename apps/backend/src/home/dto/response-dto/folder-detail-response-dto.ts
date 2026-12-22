import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ValidateNested } from 'class-validator';
import { FolderMenuResponseDto } from './folder-menu-response-dto';

export class FolderDetailResponseDto {
  @ApiProperty({
    type: String,
    description: '폴더명',
    example: '자주 먹는 아침',
  })
  folder_name: string;

  @ValidateNested({ each: true })
  @ApiProperty({
    type: [FolderMenuResponseDto],
    description: '메뉴 리스트',
  })
  @Type(() => FolderMenuResponseDto)
  menu_list: FolderMenuResponseDto[];

  @ApiProperty({
    type: [Number],
    description: '각 메뉴의 중량',
    example: [330, 250],
  })
  menu_quantities: number[];

  @ApiProperty({
    type: [Number],
    description: '각 메뉴의 입력 방식  \n0: 단위 탭  \n1: 중량 탭',
    example: [0, 1],
  })
  menu_input_modes: number[];

  constructor(
    folderName: string,
    menuList: FolderMenuResponseDto[],
    menuQuantities: number[],
    menuInputModes: number[],
  ) {
    this.folder_name = folderName;
    this.menu_list = menuList;
    this.menu_quantities = menuQuantities;
    this.menu_input_modes = menuInputModes;
  }
}
