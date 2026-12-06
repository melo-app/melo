import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from '../src/app.module';
import { buildSwaggerConfig } from '../src/swagger/swagger-config';

// 서버를 띄우지 않고 Swagger(OpenAPI) 문서만 뽑아 packages/api-types/openapi.json에 쓴다(`make generate`가 부른다).
//
// preview 모드(Nest 10)는 모듈·컨트롤러 그래프만 만들고 프로바이더 인스턴스를 만들지 않는다.
// 그래서 TypeORM·pgvector·S3·Gemini 연결이 생기지 않고, DB·.env 없이(CI 포함) 같은 결과가 나온다.
// 문서는 컨트롤러·DTO의 데코레이터 메타데이터만으로 만들어진다.
//
// 사용: ts-node -r tsconfig-paths/register scripts/generate-openapi.ts [출력 경로]
// ts-node에 --transpile-only를 붙이지 않는다. 타입 검사 없이 변환하면 타입 별칭(예: TPlatform 문자열 union)
// 필드의 design:type이 String이 아니라 Object가 되어, 서버(nest build) 문서와 다른 결과가 나온다.

const DEFAULT_OUTPUT = resolve(
  __dirname,
  '../../../packages/api-types/openapi.json',
);

/** 객체 키를 재귀적으로 알파벳순 정렬한다. 배열 순서는 의미가 있을 수 있어 그대로 둔다. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

async function main() {
  const output = resolve(process.argv[2] ?? DEFAULT_OUTPUT);

  const app = await NestFactory.create(AppModule, {
    preview: true,
    // preview 모드 안내(warn)는 숨기고 오류만 보인다.
    logger: ['error'],
  });
  try {
    const document = SwaggerModule.createDocument(app, buildSwaggerConfig());
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, JSON.stringify(sortKeys(document), null, 2) + '\n');
    console.log(
      `${output}: paths ${Object.keys(document.paths).length}, schemas ${
        Object.keys(document.components?.schemas ?? {}).length
      }`,
    );
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
