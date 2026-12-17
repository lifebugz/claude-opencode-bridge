import prettier from 'eslint-config-prettier'
import { defineConfig } from 'eslint/config'

import { base } from './tooling/eslint/base.js'

export default defineConfig(
  {
    ignores: [
      '.claude/',
      'tooling/types/',
      'harnesses/*/.claude-plugin/types/',
      'harnesses/*/node_modules/',
    ],
  },
  base,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  prettier,
  { rules: { curly: ['error', 'all'] } },
)
