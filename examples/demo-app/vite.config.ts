import { pinsight } from '@pinsight/vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { ordersApiPlugin } from './dev/orders-api-plugin';

export default defineConfig({
  // pinsight() 置于 tailwindcss() 之前，确保 Tailwind v4 @source 扫描 .pinsight/
  plugins: [react(), pinsight({ port: 4310 }), tailwindcss(), ordersApiPlugin()],
  server: {
    port: 5173,
    host: 'localhost',
  },
});
