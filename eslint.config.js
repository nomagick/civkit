// ESLint 10 flat config with typescript-eslint 8; the rules carry over the former .eslintrc.js.
const js = require('@eslint/js');
const tseslint = require('typescript-eslint');
const stylistic = require('@stylistic/eslint-plugin');
const { defineConfig } = require('eslint/config');

module.exports = defineConfig([
    { ignores: ['**/node_modules/', '**/dist/', '**/build/', 'coverage/'] },
    js.configs.recommended,
    tseslint.configs.recommended,
    {
        plugins: { '@stylistic': stylistic },
        rules: {
            '@stylistic/semi': ['error', 'always'],
            '@stylistic/semi-style': ['error', 'last'],
            'no-useless-catch': 'off',
            'prefer-rest-params': 'warn',
            'no-useless-escape': 'warn',
            'no-prototype-builtins': 'off',
            'no-extra-boolean-cast': 'off',
            'no-constant-condition': 'off',
            'no-cond-assign': 'off',
            '@typescript-eslint/no-unused-vars': ['error', {
                caughtErrors: 'none',
                ignoreRestSiblings: true,
                caughtErrorsIgnorePattern: '^_',
                argsIgnorePattern: '^_',
                varsIgnorePattern: '^_',
            }],
            '@typescript-eslint/ban-ts-comment': 'off',
            '@typescript-eslint/no-non-null-assertion': 'off',
            '@typescript-eslint/no-explicit-any': 'off',
            // Successors of ban-types, which was off.
            '@typescript-eslint/no-unsafe-function-type': 'off',
            '@typescript-eslint/no-wrapper-object-types': 'off',
            '@typescript-eslint/no-empty-object-type': 'off',
            '@typescript-eslint/no-inferrable-types': 'off',
            '@typescript-eslint/explicit-module-boundary-types': 'off',
            '@typescript-eslint/no-unnecessary-type-constraint': 'off',
            // Kept as ESLint 8 had them: only `const x = require()` is flagged, not every require().
            '@typescript-eslint/no-var-requires': 'error',
            '@typescript-eslint/no-require-imports': 'off',
            // New in the recommended sets since ESLint 8 / typescript-eslint 5, and at odds with existing code:
            // typed-event interfaces merged into their classes, sentinel initial values, ternary statements.
            '@typescript-eslint/no-unsafe-declaration-merging': 'off',
            'no-useless-assignment': 'off',
            '@typescript-eslint/no-unused-expressions': 'off',
        },
    },
    {
        // This file is CommonJS: the former env.node gave it require/module.
        files: ['eslint.config.js'],
        languageOptions: { sourceType: 'commonjs' },
        rules: { '@typescript-eslint/no-var-requires': 'off' },
    },
]);
