import { DocumentBuilder, OpenAPIObject } from '@nestjs/swagger';

// Swagger 문서의 공통 설정(제목·설명·인증 방식). 서버(main.ts의 /api 화면)와
// 앱을 띄우지 않는 문서 추출 스크립트(scripts/generate-openapi.ts → packages/api-types)가 함께 쓴다.
export function buildSwaggerConfig(): Omit<OpenAPIObject, 'paths'> {
  return (
    new DocumentBuilder()
      .setTitle('MELO API')
      .setDescription(
        'Melo API 문서입니다.  \nstatusCode 500은 에러는 서버 에러 -> 에러 내용과 함께 백엔드와 공유',
      )
      .setVersion('1.0')
      // .addTag('gyms')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          name: 'JWT',
          description: 'Enter JWT token',
          in: 'header',
        },
        'accessToken',
      )
      // .setTermsOfService('사이트 주소')
      // .setContact('담당자', '사이트 주소', '이메일 주소')
      // .setLicense('라이센스명', '사이트 주소')
      // .addServer('http://13.209.47.246:3000/', 'production')
      .build()
  );
}
