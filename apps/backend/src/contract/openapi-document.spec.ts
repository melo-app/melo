import { AppModule } from '../app.module';
import {
  collectControllers,
  describeRoutes,
  RouteContract,
} from './contract-metadata.helper-spec';
import { loadOpenApiDocument } from './openapi-conformance.helper-spec';

// 커밋된 Swagger 문서(packages/api-types/openapi.json)가 Nest 라우트 메타데이터와 맞는지 모든 라우트에 대해 확인한다(#24).
// 응답 body 대조는 응답 샘플이 있는 엔드포인트만 response-contract.spec.ts에서 하고,
// 여기서는 샘플 없이 확인할 수 있는 것(경로·성공 상태 코드·성공 래퍼 required)을 전부 본다.

/** 성공 응답이 없는 라우트(항상 403). */
const NO_SUCCESS_ROUTES = ['POST /adminAuth/signin'];

/** 본문 없이 302로 외부 로그인 페이지로 보내는 라우트. 메타데이터 status(기본 200)와 달리 302로 문서화한다. */
const REDIRECT_ROUTES = [
  'GET /userAuth/kakao',
  'GET /userAuth/kakao/web',
  'GET /userAuth/apple',
];

const SUCCESS_WRAPPER_KEYS = ['message', 'statusCode', 'data'];

const toOpenApiPath = (path: string) => path.replace(/:(\w+)/g, '{$1}');
const routeKey = (route: RouteContract) => `${route.method} ${route.path}`;

describe('OpenAPI document matches routes', () => {
  const doc = loadOpenApiDocument();
  const routes = collectControllers(AppModule).flatMap(describeRoutes);
  const operationOf = (route: RouteContract) =>
    doc.paths[toOpenApiPath(route.path)]?.[route.method.toLowerCase()];
  const successStatuses = (route: RouteContract) =>
    Object.keys(operationOf(route)?.responses ?? {}).filter((code) =>
      /^[23]\d\d$/.test(code),
    );

  it('documents every route and nothing else', () => {
    const documented = Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((m) => `${m.toUpperCase()} ${path}`),
    );
    const actual = routes.map((r) => `${r.method} ${toOpenApiPath(r.path)}`);
    expect(documented.sort()).toEqual(actual.sort());
  });

  it('documents the status code each route actually returns', () => {
    const mismatches = routes
      .filter((route) => !NO_SUCCESS_ROUTES.includes(routeKey(route)))
      .map((route) => {
        const expected = REDIRECT_ROUTES.includes(routeKey(route))
          ? ['302']
          : [String(route.status)];
        return {
          route: routeKey(route),
          documented: successStatuses(route),
          expected,
        };
      })
      .filter(
        ({ documented, expected }) => documented.join() !== expected.join(),
      );
    expect(mismatches).toEqual([]);
  });

  it('documents no success response for routes that never succeed', () => {
    const documented = routes
      .filter((route) => NO_SUCCESS_ROUTES.includes(routeKey(route)))
      .map((route) => ({
        route: routeKey(route),
        success: successStatuses(route),
      }));
    expect(documented).toEqual(
      NO_SUCCESS_ROUTES.map((route) => ({ route, success: [] })),
    );
  });

  // ResponseTransformInterceptor는 세 키를 항상 보낸다(@ResponseMsg가 없는 라우트는 성공 응답이 없는 것뿐이다).
  it('marks the success wrapper keys required on every wrapped route', () => {
    const missing = routes
      .filter(
        (route) =>
          route.interceptors.includes('ResponseTransformInterceptor') &&
          !NO_SUCCESS_ROUTES.includes(routeKey(route)) &&
          !REDIRECT_ROUTES.includes(routeKey(route)),
      )
      .filter((route) => {
        const schema: any =
          operationOf(route)?.responses?.[String(route.status)]?.content?.[
            'application/json'
          ]?.schema;
        const required = (schema?.allOf ?? [schema]).flatMap(
          (part: any) => part?.required ?? [],
        );
        return !SUCCESS_WRAPPER_KEYS.every((key) => required.includes(key));
      })
      .map(routeKey);
    expect(missing).toEqual([]);
  });

  it('has a @ResponseMsg on every wrapped route that can succeed', () => {
    const missing = routes
      .filter(
        (route) =>
          route.interceptors.includes('ResponseTransformInterceptor') &&
          !NO_SUCCESS_ROUTES.includes(routeKey(route)) &&
          !REDIRECT_ROUTES.includes(routeKey(route)) &&
          route.responseMessage === null,
      )
      .map(routeKey);
    expect(missing).toEqual([]);
  });
});
