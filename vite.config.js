import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * In production the Worker is routed on the app's own domain, so /api,
 * /exchange and /refresh-token are same-origin. `npm run dev` has no such
 * routing, so it proxies those paths to the deployed Worker — same-origin from
 * the browser's point of view, which is why the Worker needs no CORS headers.
 *
 * Set VITE_AUTH_WORKER_URL in .env to enable it.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // .env may hold a bare host ("komqom.app"); a proxy target needs a scheme.
  const raw = env.VITE_AUTH_WORKER_URL?.trim();
  const worker = raw && !/^https?:\/\//.test(raw) ? `https://${raw}` : raw;

  const proxy = worker
    ? Object.fromEntries(
        ['/api', '/exchange', '/refresh-token'].map((path) => [
          path,
          { target: worker, changeOrigin: true, secure: true },
        ]),
      )
    : undefined;

  return {
    plugins: [react()],
    server: {
      port: 3000,
      proxy,
    },
  };
});
