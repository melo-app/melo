import * as dotenv from 'dotenv';
dotenv.config({ override: true });
// .env 파일 로드

import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { SwaggerModule, SwaggerCustomOptions } from '@nestjs/swagger';
import { buildSwaggerConfig } from './swagger/swagger-config';
import { LoggingInterceptor } from './interceptors/logging-interceptor';
import { ValidationPipe } from '@nestjs/common';
// import * as cookieParser from 'cookie-parser';
import { SwaggerTheme, SwaggerThemeNameEnum } from 'swagger-themes';
import { CustomHttpExceptionFilter } from './interceptors/custom-httpException-filter';

const maskSecret = (value?: string): string =>
  value ? `${value.slice(0, 8)}...(${value.length})` : 'NOT_SET';

async function bootstrap() {
  console.log('[BOOT] ENV CHECK', {
    GEMINI_API_KEY: maskSecret(process.env.GEMINI_API_KEY),
    GEMINI_MODEL: process.env.GEMINI_MODEL ?? 'NOT_SET',
    NODE_ENV: process.env.NODE_ENV ?? 'NOT_SET',
  });

  const app = await NestFactory.create(AppModule);
  // 문서 설정은 추출 스크립트(scripts/generate-openapi.ts)와 공유한다.
  const config = buildSwaggerConfig();

  const documentFactory = () => SwaggerModule.createDocument(app, config);
  const theme = new SwaggerTheme();
  let themeColor;
  if (process.env.IP == 'localhost') {
    themeColor = SwaggerThemeNameEnum.DARK;
  } else {
    themeColor = SwaggerThemeNameEnum.CLASSIC;
  }

  const customCss =
    theme.getBuffer(themeColor) +
    `
    .renderedMarkdown p,
    .renderedMarkdown pre,
    div.prop-format {
      white-space: pre-line !important;
    }
  `;
  const myCustom: SwaggerCustomOptions = {
    customCss,
    swaggerOptions: {
      docExpansion: 'none',
      apisSorter: 'alpha',
    },
  };

  SwaggerModule.setup('api', app, documentFactory, myCustom);

  app.useGlobalInterceptors(new LoggingInterceptor());
  //글로벌 HttpException 필터 등록
  app.useGlobalFilters(new CustomHttpExceptionFilter());

  // 글로벌 ValidationPipe 설정
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );

  // // cookie parser 미들웨어 추가
  // app.use(cookieParser());

  // const whitelist = ['http://localhost:3000/'];
  app.enableCors({
    exposedHeaders: ['x-request-id'],
  });

  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
