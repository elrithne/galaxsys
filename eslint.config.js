import globals from 'globals';
import pluginJs from '@eslint/js';
import eslintPluginPrettier from 'eslint-plugin-prettier/recommended';

/** @type {import('eslint').Linter.Config[]} */
export default [
  {
    files: ['**/*.js']
  },
  {
    languageOptions: {
      globals: globals.node
    }
  },
  pluginJs.configs.recommended,
  eslintPluginPrettier,
  {
    rules: {
      'no-unused-vars': 'warn',
      'no-undef': 'error',
      'prettier/prettier': [
        'warn',
        {
          trailingComma: 'none',
          tabWidth: 2,
          semi: true,
          singleQuote: true,
          useTabs: false,
          printWidth: 140,
          proseWrap: 'preserve',
          bracketSpacing: true,
          arrowParens: 'always'
        }
      ]
    }
  }
];
