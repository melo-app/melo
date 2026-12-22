import { ApiProperty } from '@nestjs/swagger';
import { MenuEntity } from '../../entity/menu.entity';
import { MenuSimpleResponseDto } from './menu-simple-response-dto';

// 폴더에 담긴 메뉴. 사용자가 지운 내 음식도 폴더에서 직접 뺄 때까지 '삭제됨'으로 남는다
export class FolderMenuResponseDto extends MenuSimpleResponseDto {
  @ApiProperty({
    type: Number,
    description: '삭제 여부  \n0: 사용 중  \n1: 삭제됨',
    example: 0,
  })
  is_deleted: number;

  constructor(menu: MenuEntity) {
    super(menu);
    this.is_deleted = menu.is_deleted;
  }
}
