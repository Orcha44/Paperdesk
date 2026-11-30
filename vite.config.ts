import { defineConfig } from 'vite';

export default defineConfig({
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('pdfjs-dist')) return 'pdf-viewer';
          if (id.includes('pdf-lib') || id.includes('@pdf-lib')) return 'pdf-export';
          if (id.includes('/fabric/') || id.includes('\\fabric\\')) return 'canvas-editor';
        },
      },
    },
  },
});
