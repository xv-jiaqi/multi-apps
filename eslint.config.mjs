import base from '@repo/config-eslint/base';

const dialogNames = [
  'Dialog',
  'DialogTrigger',
  'DialogPortal',
  'DialogOverlay',
  'DialogClose',
  'DialogContent',
  'DialogHeader',
  'DialogFooter',
  'DialogTitle',
  'DialogDescription',
  'AlertDialog',
  'AlertDialogTrigger',
  'AlertDialogPortal',
  'AlertDialogOverlay',
  'AlertDialogContent',
  'AlertDialogHeader',
  'AlertDialogFooter',
  'AlertDialogTitle',
  'AlertDialogDescription',
  'AlertDialogAction',
  'AlertDialogCancel',
];

export default [
  ...base,
  {
    ignores: [
      'apps/cardhub/e2e/.auth/**',
      'apps/cardhub/e2e/test-results/**',
      'apps/cardhub/e2e/playwright-report/**',
      'apps/cardhub/e2e/blob-report/**',
      // Classic browser scripts (no modules); theme-init is appendix §D verbatim.
      'apps/cardhub/web/public/theme-init.js',
      'apps/cardhub/web/public/config.js',
    ],
  },
  {
    // Nest 的依赖注入靠 emitDecoratorMetadata：构造函数参数的类型在运行时要用到，不能改成 import type。
    // 告诉 typescript-eslint 这一点，consistent-type-imports 就不会误报这些导入（PR3 待办 7）。
    files: ['apps/agent-hub/server/**/*.ts'],
    languageOptions: {
      parserOptions: { emitDecoratorMetadata: true, experimentalDecorators: true },
    },
  },
  {
    // CH-251：Taro H5 把 Button 渲染成 taro-button-core、View 渲染成 taro-view-core，默认 tabindex=-1，
    // 键盘按不到。可点的控件一律走 @repo/ui-mini 的 FocusableButton / PrimaryButton / Link。
    files: ['apps/cardhub/miniapp/src/**/*.{ts,tsx}'],
    ignores: [
      'apps/cardhub/miniapp/src/**/*.test.{ts,tsx}',
      'apps/cardhub/miniapp/src/test-stubs/**',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@tarojs/components',
              importNames: ['Button', 'Navigator'],
              message:
                'H5 下 Button / Navigator 不能 Tab 聚焦，改用 @repo/ui-mini 的 FocusableButton 或 Link。',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'JSXOpeningElement[name.name=/^(View|Text|Image|ScrollView)$/] > JSXAttribute[name.name=/^on(Click|Tap)$/]',
          message:
            'H5 下 View / Text / Image 加 onClick 不能 Tab 聚焦也没有键盘触发，改用 @repo/ui-mini 的 FocusableButton 或 Link。',
        },
      ],
    },
  },
  {
    files: ['apps/agent-hub/web/src/**/*.{ts,tsx}'],
    ignores: ['apps/agent-hub/web/src/components/hub-dialog.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@repo/ui-web',
              importNames: dialogNames,
              message: 'Dialog / AlertDialog 只能从 components/hub-dialog.tsx 导入。',
            },
          ],
        },
      ],
    },
  },
];
