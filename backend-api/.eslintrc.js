require('./scripts/typescript-api-compat.cjs');
module.exports = {
  parser: '@typescript-eslint/parser',
  parserOptions: {
    project: './tsconfig.json',
    tsconfigRootDir : __dirname,
    sourceType: 'module',
  },
  plugins: ['@typescript-eslint/eslint-plugin'],
  extends: [
    'plugin:@typescript-eslint/recommended',
    'plugin:prettier/recommended',
  ],
  root: true,
  env: {
    node: true,
    jest: true,
  },
  ignorePatterns: ['.eslintrc.js', 'src/connection/knex-dialects/**'],
  rules: {
    '@typescript-eslint/interface-name-prefix': 'off',
    '@typescript-eslint/explicit-function-return-type': 'off',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
    '@typescript-eslint/no-explicit-any': 'off',
    'no-restricted-syntax': [
      'error',
      {
        selector:
          ":matches(CallExpression[callee.property.name=/^(select|addSelect)$/] Literal[value=/\\s(as|AS)\\s+[a-z]+[A-Z]/], CallExpression[callee.property.name=/^(select|addSelect)$/] TemplateElement[value.raw=/\\s(as|AS)\\s+[a-z]+[A-Z]/])",
        message:
          'PostgreSQL lower-cases an unquoted alias, so the row has no such key. Pass the alias separately: .addSelect("AVG(t.x)", "avgX"), or quote it with query.escape("avgX") as widget.service.ts does.',
      },
      {
        selector:
          'CallExpression[callee.property.name=/^getRaw(Many|One)$/] CallExpression[callee.property.name=/^(select|addSelect)$/][arguments.length=1] > Literal[value=/^\\w+\\.\\w+$/]',
        message:
          'Without an alias a raw row is keyed table_column, not column. Name it: .select("t.column", "column").',
      },
      {
        selector:
          'CallExpression[callee.property.name=/^(select|addSelect|where|andWhere|leftJoin|innerJoin|orderBy|groupBy)$/] Literal[value=/`/]',
        message: 'A MySQL backtick is a syntax error on PostgreSQL. Quote with query.escape(name).',
      },
    ],
  },
};
