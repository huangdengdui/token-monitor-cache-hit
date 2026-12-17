import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export const sourceDirectory = join(root, 'cache-overview');

export function encodePackage(directory = sourceDirectory) {
  const manifestPath = join(directory, 'manifest.json');
  if (!lstatSync(manifestPath).isFile()) throw new Error('Expected a regular manifest.json file');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const files = Object.create(null);
  const seen = new Set(['manifest.json']);
  for (const name of manifest.files) {
    if (!/^[a-z\d][a-z\d._-]*$/i.test(name) || seen.has(name.toLowerCase())) {
      throw new Error('Invalid or duplicate package file: ' + name);
    }
    const path = join(directory, name);
    if (!lstatSync(path).isFile()) throw new Error('Expected a regular package file: ' + name);
    files[name] = readFileSync(path).toString('base64');
    seen.add(name.toLowerCase());
  }

  const bytes = Buffer.from(JSON.stringify({ format: 2, manifest, files }));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (!/^[a-z\d-]+$/.test(manifest.id) || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    throw new Error('Expected a package ID and a stable release version');
  }
  return { bytes, sha256, filename: `${manifest.id}-${manifest.version}.tmplugin` };
}

function build() {
  const { bytes, sha256, filename } = encodePackage();
  const output = join(root, 'dist');
  mkdirSync(output, { recursive: true });
  const staging = mkdtempSync(join(output, '.build-'));
  try {
    writeFileSync(join(staging, filename), bytes);
    writeFileSync(join(staging, filename + '.sha256'), `${sha256}  ${filename}\n`);
    renameSync(join(staging, filename), join(output, filename));
    renameSync(join(staging, filename + '.sha256'), join(output, filename + '.sha256'));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  console.log(`dist/${filename}\nSHA-256 ${sha256}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    build();
  } catch (error) {
    const reason = {
      ENOENT: 'A required file is missing',
      EACCES: 'Permission denied',
      EPERM: 'Permission denied'
    }[error?.code] ?? 'Check the plugin manifest, source files, and dist directory';
    console.error('Build failed. ' + reason + '.');
    process.exitCode = 1;
  }
}
