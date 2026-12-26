import process from 'node:process';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,          // reachable from outside the container
    port: 5173,
    strictPort: true,    // the backend only allows this origin
    watch: { usePolling: process.env.VITE_USE_POLLING === 'true' },
  },
});