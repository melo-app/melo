import { readFileSync } from 'fs';
import { join } from 'path';

// 실제 HTTP 응답 body가 커밋된 Swagger 문서(packages/api-types/openapi.json)의 응답 스키마와 맞는지 검사한다.
// 웹·앱이 쓰는 생성 타입(schema.gen.ts)이 이 문서에서 나오므로, 여기서 통과하면 생성 타입도 실제 응답과 맞다.
// 커밋된 문서가 최신인지는 make generate-check가 따로 지킨다.
//
// 새 패키지 없이 이 저장소 문서에 나오는 OpenAPI 3.0 키워드만 지원한다:
// $ref(#/components/schemas/*), allOf, oneOf, type, properties, required, nullable, items, enum, additionalProperties.
// 문서에 속성 목록(properties)이 있는 객체에서 문서에 없는 키가 응답에 있으면 위반으로 센다
// (생성 타입에 없는 필드라 웹·앱이 모르는 값이 된다).
// 파일명이 `-spec.ts`로 끝나 dist에 포함되지 않고 jest 테스트로 실행되지도 않는다.

type Schema = {
  $ref?: string;
  allOf?: Schema[];
  oneOf?: Schema[];
  type?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  nullable?: boolean;
  items?: Schema;
  enum?: unknown[];
  additionalProperties?: boolean | Schema;
};

export type OpenApiDocument = {
  paths: Record<
    string,
    Record<
      string,
      {
        responses?: Record<
          string,
          { content?: Record<string, { schema?: Schema }> }
        >;
      }
    >
  >;
  components: { schemas: Record<string, Schema> };
};

export const OPENAPI_PATH = join(
  __dirname,
  '../../../../packages/api-types/openapi.json',
);

let cachedDocument: OpenApiDocument | undefined;
export function loadOpenApiDocument(): OpenApiDocument {
  cachedDocument ??= JSON.parse(readFileSync(OPENAPI_PATH, 'utf8'));
  return cachedDocument;
}

function resolveRef(doc: OpenApiDocument, schema: Schema): Schema {
  let current = schema;
  const seen = new Set<string>();
  while (current.$ref) {
    const name = current.$ref.replace('#/components/schemas/', '');
    if (seen.has(name)) throw new Error(`순환 $ref: ${current.$ref}`);
    seen.add(name);
    const target = doc.components.schemas[name];
    if (!target) throw new Error(`문서에 없는 $ref: ${current.$ref}`);
    current = target;
  }
  return current;
}

/** allOf·$ref를 펼쳐 객체 스키마 하나로 합친다(properties·required 합집합). */
function flatten(doc: OpenApiDocument, schema: Schema): Schema {
  const resolved = resolveRef(doc, schema);
  // `{ $ref, nullable: true }`처럼 $ref 옆에 적은 nullable은 참조 대상에 없으므로 따로 옮긴다.
  const nullable = schema.nullable || resolved.nullable;
  if (!resolved.allOf) return { ...resolved, nullable };
  const parts = resolved.allOf.map((p) => flatten(doc, p));
  // allOf는 모든 조각을 만족해야 하므로 null은 모든 조각이 nullable일 때만 허용한다
  // (allOf 옆에 직접 적은 nullable은 위에서 따로 반영했다).
  const merged: Schema = {
    ...resolved,
    nullable: nullable || parts.every((part) => part.nullable),
    allOf: undefined,
  };
  for (const part of parts) {
    // 합치면 의미가 바뀌는 키워드는 조용히 버리지 않고 실패시킨다.
    if (part.oneOf || part.enum) {
      throw new Error('allOf 안의 oneOf·enum은 지원하지 않는다');
    }
    merged.type ??= part.type;
    merged.properties = { ...merged.properties, ...part.properties };
    merged.required = [...(merged.required ?? []), ...(part.required ?? [])];
    merged.additionalProperties ??= part.additionalProperties;
  }
  return merged;
}

function typeOfJson(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function validate(
  doc: OpenApiDocument,
  value: unknown,
  rawSchema: Schema,
  at: string,
  out: string[],
): void {
  const schema = flatten(doc, rawSchema);

  if (value === null) {
    // 타입을 전혀 적지 않은 스키마(`{}`)는 아무 값이나 허용한다.
    const unconstrained =
      !schema.type &&
      !schema.properties &&
      !schema.items &&
      !schema.enum &&
      !schema.oneOf;
    if (!schema.nullable && schema.type !== 'null' && !unconstrained) {
      out.push(
        `${at}: null인데 문서에 nullable이 없다(${schema.type ?? 'object'})`,
      );
    }
    return;
  }

  if (schema.oneOf) {
    const matches = schema.oneOf.filter((option) => {
      const errors: string[] = [];
      validate(doc, value, option, at, errors);
      return errors.length === 0;
    }).length;
    if (matches !== 1) {
      out.push(`${at}: oneOf 중 ${matches}개와 맞는다(1개여야 한다)`);
    }
    return;
  }

  if (schema.enum && !schema.enum.includes(value)) {
    out.push(
      `${at}: ${JSON.stringify(value)}은(는) enum ${JSON.stringify(schema.enum)}에 없다`,
    );
  }

  const actual = typeOfJson(value);
  switch (schema.type) {
    case undefined:
      break;
    case 'integer':
      if (!Number.isInteger(value))
        out.push(`${at}: integer가 아니다(${actual})`);
      break;
    case 'null':
      out.push(`${at}: 문서는 null인데 ${actual}이다`);
      return;
    case 'string':
    case 'number':
    case 'boolean':
    case 'array':
    case 'object':
      if (actual !== schema.type) {
        out.push(`${at}: 문서는 ${schema.type}인데 실제는 ${actual}이다`);
        return;
      }
      break;
    default:
      out.push(`${at}: 지원하지 않는 type ${schema.type}`);
      return;
  }

  if (actual === 'array' && schema.items) {
    (value as unknown[]).forEach((item, index) =>
      validate(doc, item, schema.items, `${at}[${index}]`, out),
    );
  }

  if (actual === 'object' && (schema.properties || schema.required)) {
    const record = value as Record<string, unknown>;
    const properties = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!(key in record))
        out.push(`${at}.${key}: 문서는 required인데 응답에 없다`);
    }
    for (const [key, item] of Object.entries(record)) {
      if (properties[key]) {
        validate(doc, item, properties[key], `${at}.${key}`, out);
      } else if (typeof schema.additionalProperties === 'object') {
        validate(doc, item, schema.additionalProperties, `${at}.${key}`, out);
      } else if (schema.additionalProperties !== true) {
        out.push(`${at}.${key}: 문서에 없는 키다`);
      }
    }
  }
}

/**
 * 응답 body가 문서의 `paths[path][method].responses[status]` JSON 스키마와 맞는지 검사하고 위반 목록을 돌려준다.
 * 비어 있으면 맞는다.
 */
export function findOpenApiViolations(
  method: string,
  path: string,
  status: number,
  body: unknown,
): string[] {
  const doc = loadOpenApiDocument();
  const operation = doc.paths[path]?.[method.toLowerCase()];
  if (!operation) return [`문서에 ${method} ${path}가 없다`];
  const schema =
    operation.responses?.[String(status)]?.content?.['application/json']
      ?.schema;
  if (!schema) {
    return [`문서의 ${method} ${path}에 ${status} JSON 응답 스키마가 없다`];
  }
  const out: string[] = [];
  validate(doc, body, schema, 'body', out);
  return out;
}
