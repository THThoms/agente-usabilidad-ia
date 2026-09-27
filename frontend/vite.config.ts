import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// strictPort: si el 5180 está ocupado, falla en vez de saltar a otro puerto
export default defineConfig({
  plugins: [react()],
  server: { port: 5180, strictPort: true },
  preview: { port: 5180, strictPort: true },
});
