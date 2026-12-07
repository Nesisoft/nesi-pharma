import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

// Lint runs in CI (.github/workflows/ci.yml) and must stay at 0 errors.
// Unused arguments and caught errors can be named _something on purpose.
const unusedVars = (extra = {}) => ['error', { varsIgnorePattern: '^[A-Z_]', argsIgnorePattern: '^[A-Z_]', caughtErrorsIgnorePattern: '^_', ...extra }]

export default defineConfig([
  globalIgnores(['dist', 'dist-cloud', 'release', 'resources', 'coverage']),
  {
    files: ['**/*.{js,jsx,cjs}'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    rules: {
      'no-unused-vars': unusedVars(),
    },
  },
  {
    // The React app: its hooks and fast refresh rules (not the Node code below)
    files: ['src/**/*.{js,jsx}'],
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
  },
  {
    // Modules that export a provider with its hooks (useAuth, useFeatures,
    // useDataAccess), the router, and tests: fast refresh reloads them whole,
    // which is fine; splitting them up would gain nothing
    files: ['src/hooks/**/*.{js,jsx}', 'src/router.jsx', 'src/test/**/*.{js,jsx}', 'src/**/__tests__/**/*.{js,jsx}'],
    rules: {
      'react-refresh/only-export-components': 'off',
    },
  },
  {
    // Tests run in Node (Vitest): its globals too
    files: ['src/test/**/*.{js,jsx}', 'src/**/__tests__/**/*.{js,jsx}'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
  },
  {
    // Node.js code: Electron main/preload, the backend, build scripts and the real-app test
    files: ['electron/**/*.js', 'backend/**/*.js', 'scripts/**/*.js', 'e2e/**/*.{js,cjs}', '*.config.js'],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      // Express only treats a handler as error middleware if it declares 4 args
      'no-unused-vars': unusedVars({ argsIgnorePattern: '^(next|_.*)$' }),
    },
  },
])
