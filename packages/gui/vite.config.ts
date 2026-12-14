import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4110',
        changeOrigin: true,
        headers: { origin: 'http://127.0.0.1:4110' },
      },
      '/mcp': {
        target: 'http://127.0.0.1:4110',
        changeOrigin: true,
        headers: { origin: 'http://127.0.0.1:4110' },
      },
    },
  },
});
