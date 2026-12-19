import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import manifest from './manifest.json';

// Build-time choice of which Chrome extension a build pairs with. Each variant has
// its own public key, so its own fixed extension ID, and the two can be installed
// side by side (for example the sandbox and the production extension).
// INNOVISTA_EXTENSION_VARIANT=production selects the production one; anything
// else, or nothing, keeps the default extension and its existing ID.
export interface ExtensionVariant {
  name: string;
  description: string;
  keyFile: string;
}

const variants: Record<'default' | 'production', ExtensionVariant> = {
  default: {
    name: 'Send to IMT',
    description: manifest.description,
    keyFile: 'key.pub.txt',
  },
  production: {
    name: 'IMT Production',
    description: manifest.description.replace('in IMT', 'in IMT Production'),
    keyFile: 'production.key.pub.txt',
  },
};

export function extensionVariant(value = process.env.INNOVISTA_EXTENSION_VARIANT) {
  return value === 'production' ? variants.production : variants.default;
}

export function extensionKey(root: string, variant: ExtensionVariant) {
  return readFileSync(join(root, 'extension', variant.keyFile), 'utf8').trim();
}

// Chrome's ID for an unpacked extension: the first 32 hex digits of the SHA-256
// of the DER public key, each digit mapped to a letter a-p.
export function extensionIdFromKey(key: string) {
  return createHash('sha256')
    .update(Buffer.from(key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/./g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
}
