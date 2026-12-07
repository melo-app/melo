// @ts-check
// 백엔드 ESLint flat config(ESLint 10, #75). ESLint 8 `.eslintrc.js`의 규칙을 그대로 옮겼다(규칙 추가·변경 없음).
// 검사 대상 파일은 이 파일이 아니라 `make backend-lint`·`npm run lint`의 glob(`{src,apps,libs,test}/**/*.ts`)이 정한다.
// `.eslintrc.js`의 `env: { node, jest }`는 옮기지 않았다. 전역 변수 목록만 정하는 설정인데 그 목록을 읽는 규칙(`no-undef` 등)이 꺼져 있다(#75 결정).
import tsPlugin from '@typescript-eslint/eslint-plugin';
import prettierRecommended from 'eslint-plugin-prettier/recommended';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig([
  globalIgnores(['eslint.config.mjs']),
  // = 'plugin:@typescript-eslint/recommended' (parser·플러그인 등록, TS가 대신 잡는 core 규칙 끄기, 추천 규칙)
  tsPlugin.configs['flat/recommended'],
  // = 'plugin:prettier/recommended' (eslint-config-prettier로 포맷 규칙을 끄고 prettier/prettier를 error로)
  prettierRecommended,
  {
    // flat config는 쓰지 않는 eslint-disable 주석을 기본 'warn'으로 보고한다. ESLint 8(eslintrc)처럼 보고하지 않게 둔다.
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    languageOptions: {
      sourceType: 'module',
      parserOptions: {
        project: 'tsconfig.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/interface-name-prefix': 'off',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },
]);
