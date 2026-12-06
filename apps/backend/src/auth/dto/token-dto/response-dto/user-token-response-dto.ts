import { ApiProperty, getSchemaPath } from '@nestjs/swagger';
import { UserResponseDto } from '../../user-dto/response-dto/user-response-dto';

// Swagger 문서 전용 DTO. 핸들러는 같은 모양의 객체 리터럴을 돌려준다(이 클래스를 만들지 않는다).
// 키 이름은 실제 응답(계약 스냅샷)과 같아야 한다.

/** 카카오·애플 로그인 콜백 응답 data */
export class UserTokenResponseDto {
  @ApiProperty({ example: 'accessTokenExample' })
  accessToken: string;

  @ApiProperty({ example: 'refreshTokenExample' })
  refreshToken: string;

  @ApiProperty({
    oneOf: [{ $ref: getSchemaPath(UserResponseDto) }],
  })
  user: UserResponseDto;
}

/** POST /commonAuth/refresh 응답 data. 사용자 키가 `user`가 아니라 `member`다. */
export class RefreshTokenResponseDto {
  @ApiProperty({ example: 'accessTokenExample' })
  accessToken: string;

  @ApiProperty({ example: 'refreshTokenExample' })
  refreshToken: string;

  @ApiProperty({
    oneOf: [{ $ref: getSchemaPath(UserResponseDto) }],
  })
  member: UserResponseDto;
}
