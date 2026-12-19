import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { build } from 'vite';
import { Resvg } from '@resvg/resvg-js';
import pkg from '../package.json';
import manifest from '../extension/manifest.json';
import { extensionKey, extensionVariant } from '../extension/variant';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'extension');
const target = resolve(process.argv[2] ?? root);
const output = join(target, 'dist-extension');
const scripts = ['popup', 'background'];
const pages = ['popup.html'];

// ZIP store format with a fixed date and flat, explicitly listed entries.
async function zipFiles(files: string[]) {
  const local: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const data = await readFile(join(output, file));
    const name = Buffer.from(file);
    const checksum = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x21, 12); // 1980-01-01
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, data);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    directory.push(entry, name);
    offset += header.length + name.length + data.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  await writeFile(join(target, 'dist-extension.zip'), Buffer.concat([...local, central, end]));
}

const configured = new URL(
  process.env.INNOVISTA_ORIGIN ?? 'https://innovista-research-ai.zengineeringapp.com',
);
if (
  !['http:', 'https:'].includes(configured.protocol) ||
  configured.href !== configured.origin + '/'
) {
  throw new Error('INNOVISTA_ORIGIN must be an HTTP or HTTPS origin.');
}
const origin = configured.origin;
await mkdir(output, { recursive: true });
for (const name of scripts) {
  await build({
    configFile: false,
    envDir: false,
    publicDir: false,
    logLevel: 'warn',
    define: { __INNOVISTA_ORIGIN__: JSON.stringify(origin) },
    build: {
      outDir: output,
      emptyOutDir: name === scripts[0],
      minify: false,
      lib: {
        entry: join(source, name + '.ts'),
        name: 'InnovistaExtension',
        formats: ['iife'],
        fileName: () => name + '.js',
      },
    },
  });
}
await Promise.all(pages.map((name) => copyFile(join(source, name), join(output, name))));
const mark = await readFile(join(source, 'mark.svg'), 'utf8');
for (const [size, name] of Object.entries(manifest.icons)) {
  const icon = new Resvg(mark, { fitTo: { mode: 'width', value: Number(size) } });
  await writeFile(join(output, name), icon.render().asPng());
}
const pattern = origin + '/*';
const variant = extensionVariant();
await writeFile(
  join(output, 'manifest.json'),
  JSON.stringify(
    {
      ...manifest,
      name: variant.name,
      description: variant.description,
      key: extensionKey(root, variant),
      version: manifest.version || pkg.version,
      externally_connectable: { matches: [pattern] },
    },
    null,
    2,
  ) + '\n',
);
await zipFiles([
  'manifest.json',
  ...pages,
  ...Object.values(manifest.icons),
  ...scripts.map((name) => name + '.js'),
]);
