// openapi.json → src/schema.gen.ts. `npm run generate`(루트 `make generate`)가 부른다.
//
// openapi-typescript CLI 대신 Node API를 쓰는 이유: multipart 파일 필드(`type: string, format: binary`)를
// `Blob`으로 내보내는 `transform` 옵션이 CLI에는 없다(기본값은 string). 그 밖의 결과는 CLI와 같게
// 머리말(COMMENT_HEADER)과 `emptyObjectsUnknown`(CLI `--empty-objects-unknown`)을 그대로 쓴다.
// 웹의 `File`은 `Blob`의 하위 타입이라 그대로 넣을 수 있고, 앱(RN)은 `{uri, name, type}`을 Blob으로 캐스팅한다.
import { writeFileSync } from 'node:fs';
import openapiTS, { astToString, COMMENT_HEADER } from 'openapi-typescript';
import ts from 'typescript';

const BLOB = ts.factory.createTypeReferenceNode(
  ts.factory.createIdentifier('Blob'),
);
const NULL = ts.factory.createLiteralTypeNode(ts.factory.createNull());

const input = new URL('../openapi.json', import.meta.url);
const output = new URL('../src/schema.gen.ts', import.meta.url);

const ast = await openapiTS(input, {
  emptyObjectsUnknown: true,
  transform(schemaObject) {
    if (schemaObject.format === 'binary') {
      return schemaObject.nullable
        ? ts.factory.createUnionTypeNode([BLOB, NULL])
        : BLOB;
    }
    return undefined;
  },
});

writeFileSync(output, `${COMMENT_HEADER}${astToString(ast)}`);
console.log(`openapi.json → src/schema.gen.ts`);
