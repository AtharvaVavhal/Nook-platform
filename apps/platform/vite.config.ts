import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { checkApiBase } from '../web/src/apiBaseCheck';

export default defineConfig(({ mode }) => {
  // Disposable QA runs must not read local deployment configuration.
  const env =
    process.env.NOOK_ISOLATED_TEST_RUN === '1' ? {} : loadEnv(mode, process.cwd(), 'VITE_');
  const warning = checkApiBase(mode, env.VITE_API_BASE);
  if (warning) console.warn(`\n[nook admin] WARNING: ${warning}\n`);
  return {
    plugins: [react()],
    // The CSP allows fonts from this origin only, so no asset may be inlined as a data: URL.
    build: { assetsInlineLimit: 0 },
    server: {
      port: 5175,
      strictPort: true,
      proxy: {
        '/api': {
          target: process.env.PLATFORM_DEV_API ?? 'http://localhost:3000',
          changeOrigin: true,
        },
      },
    },
  };
});
