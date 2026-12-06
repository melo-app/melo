import { sentryVitePlugin } from "@sentry/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig, type Rollup } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

const VENDOR_CHUNKS: [name: string, pattern: RegExp][] = [
  // React 본체와 rollup의 CommonJS 변환 도우미(Sentry·Amplitude도 함께 쓴다)를 한 파일에
  ["vendor-react", /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]|commonjsHelpers/],
  ["vendor-amplitude", /[\\/]node_modules[\\/]@amplitude[\\/]/],
  ["vendor-sentry", /[\\/]node_modules[\\/]@sentry[\\/]/],
];

// entry에서 정적 import만 따라가 닿는 모듈인가. 동적 import(지연 로딩)로만 닿는 모듈은 벤더 청크에 넣지 않는다
function isEagerModule(id: string, getModuleInfo: Rollup.GetModuleInfo, cache: Set<string>, visiting = new Set<string>()): boolean {
  if (cache.has(id)) return true;
  if (visiting.has(id)) return false;
  visiting.add(id);
  const info = getModuleInfo(id);
  const eager = !!info && (info.isEntry || info.importers.some((importer) => isEagerModule(importer, getModuleInfo, cache, visiting)));
  if (eager) cache.add(id);
  return eager;
}

const eagerModules = new Set<string>();

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tsconfigPaths(),
    // 토큰이 있는 빌드(Vercel)에서만 소스맵을 만들어 올리고, 배포 결과물에는 남기지 않는다
    sentryVitePlugin({
      org: "melo-46",
      project: "melo-web",
      authToken: process.env.SENTRY_AUTH_TOKEN,
      telemetry: false,
      // 기본값은 업로드 실패 시 빌드를 멈춘다. 배포는 계속하고 경고만 남긴다
      errorHandler: (error) => {
        console.warn("[sentry] 소스맵 업로드 실패", error);
      },
      bundleSizeOptimizations: {
        excludeDebugStatements: true,
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        // 큰 라이브러리를 메인 청크에서 떼어 낸다. 첫 화면에 받는 양은 같고(#29 측정),
        // 앱 코드만 바뀐 배포에서 이 파일들이 브라우저 캐시에 남는다.
        // 첫 화면을 실제로 줄이려면 Amplitude를 동적 import로 늦춰야 한다(별도 이슈).
        // 객체 형태({ 이름: [패키지] })는 React 본체를 vendor-sentry에 넣어 벤더 청크끼리 서로 import하게 했고,
        // 경로만으로 묶으면 세션 리플레이(rrweb)처럼 지연 로딩되던 모듈까지 첫 요청에 들어와서 둘 다 쓰지 않는다
        manualChunks(id, { getModuleInfo }) {
          const vendor = VENDOR_CHUNKS.find(([, pattern]) => pattern.test(id));
          if (!vendor || !isEagerModule(id, getModuleInfo, eagerModules)) return undefined;
          return vendor[0];
        },
      },
    },
  },
});
