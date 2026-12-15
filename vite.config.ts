import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { extensionIdFromKey, extensionKey, extensionVariant } from './extension/variant';

// The extension this web build talks to (INNOVISTA_EXTENSION_VARIANT). Its ID is
// public, derived from the variant's public key, never a secret.
const extensionId = extensionIdFromKey(
  extensionKey(fileURLToPath(new URL('./', import.meta.url)), extensionVariant()),
);

export default defineConfig({
  plugins: [react()],
  define: { __IMT_EXTENSION_ID__: JSON.stringify(extensionId) },
  server: {
    host: '127.0.0.1',
    fs: {
      strict: true,
      deny: [
        '**/.env*',
        '**/*.db*',
        '**/.*key*',
        '**/.*secret*',
        '**/server/**',
        '**/data/**',
        '**/docs/**',
        '**/tests/**',
        '**/*.pem',
      ],
    },
  },
});
