import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const cesiumRoot = path.dirname(require.resolve('cesium/package.json'));
const cesiumBuild = path.join(cesiumRoot, 'Build/Cesium');

// Cesium 的 Web Worker、WASM 解碼器與貼圖資產是執行期才動態載入的，
// 打包器看不到這些參照，必須原樣複製並用 CESIUM_BASE_URL 告訴它去哪裡找。
const CESIUM_BASE_URL = '/cesium';

export default defineConfig({
  define: {
    CESIUM_BASE_URL: JSON.stringify(CESIUM_BASE_URL),
  },
  plugins: [
    react(),
    viteStaticCopy({
      targets: ['Workers', 'ThirdParty', 'Assets', 'Widgets'].map((dir) => ({
        src: path.join(cesiumBuild, dir).replace(/\\/g, '/'),
        dest: 'cesium',
      })),
    }),
  ],
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    // satellite.js 的 WASM 執行期在預打包時會被壓成不可用的形式，排除後由 Vite 原樣提供。
    exclude: ['satellite.js'],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.API_TARGET || 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    chunkSizeWarningLimit: 4096,
  },
});
