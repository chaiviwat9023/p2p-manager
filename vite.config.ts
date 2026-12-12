import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { cloudflare } from '@cloudflare/vite-plugin';

const isVitest = Boolean(process.env.VITEST);

export default defineConfig({
  plugins: [react(), tailwindcss(), ...(!isVitest ? [cloudflare()] : [])],
  clearScreen: false,
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
});
