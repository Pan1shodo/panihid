import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/run': 'http://127.0.0.1:3001', '/mouse': 'http://127.0.0.1:3001', '/click': 'http://127.0.0.1:3001' } },
});
