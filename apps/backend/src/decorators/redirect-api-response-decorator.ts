import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

export interface RedirectApiResponseOption {
  description: string;
}

// 브라우저를 외부 로그인 페이지로 보내는 엔드포인트의 문서. 본문 없이 302 + Location 헤더로 응답한다
// (passport AuthGuard의 redirect, express response.redirect 모두 302). 문서 메타데이터에만 쓰인다.
export const RedirectApiResponse = (option: RedirectApiResponseOption) =>
  applyDecorators(
    ApiResponse({
      status: 302,
      description: option.description,
      headers: {
        Location: {
          description: '이동할 로그인 페이지 URL',
          schema: { type: 'string' },
        },
      },
    }),
  );
