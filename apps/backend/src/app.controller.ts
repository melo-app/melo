import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { AppService } from './app.service';

// 두 엔드포인트 모두 ResponseTransformInterceptor를 쓰지 않아 {message, statusCode, data} 래퍼가 없다.
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  // Express가 문자열 응답을 text/html로 보낸다.
  @ApiOkResponse({
    description: '서버 응답 확인용 문자열(래퍼 없음)',
    content: {
      'text/html': { schema: { type: 'string', example: 'Hello World!' } },
    },
  })
  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  @ApiOkResponse({
    description: '헬스 체크(래퍼 없음). 배포 스크립트·모니터링이 부른다',
    schema: {
      type: 'object',
      properties: { ok: { type: 'boolean', example: true } },
      required: ['ok'],
    },
  })
  @Get('/health')
  health() {
    return { ok: true };
  }
}
