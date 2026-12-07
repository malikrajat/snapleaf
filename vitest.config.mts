import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const packageJson = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf-8')
) as { version: string };

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version)
  },
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['node_modules/**', 'tools/**', 'out/**', 'dist/**', 'analysis/**'],
    environment: 'node',
    reporters: ['default']
  }
});
