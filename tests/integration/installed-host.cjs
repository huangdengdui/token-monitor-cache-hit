'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isBuiltin } = require('node:module');

const host = process.argv[2] || process.env.TOKEN_MONITOR_HOST;
if (!host) throw new Error('Pass a Token Monitor 0.109.0 .app or app.asar path');
const asarPath = path.resolve(host.endsWith('.app') ? path.join(host, 'Contents/Resources/app.asar') : host);
const archive = fs.readFileSync(asarPath);
const base = 8 + archive.readUInt32LE(4);
const header = JSON.parse(archive.subarray(16, 16 + archive.readUInt32LE(12)));
const cache = new Map();

function entry(name) {
  return name.split('/').reduce((current, part) => current?.files?.[part], header);
}

function bytes(name) {
  const file = entry(name);
  if (!file || file.offset == null) throw new Error(`No packed entry: ${name}`);
  const start = base + Number(file.offset);
  return archive.subarray(start, start + file.size);
}

function source(name) { return bytes(name).toString('utf8'); }

function extractTree(name, root) {
  const file = entry(name);
  if (file.files) {
    for (const child of Object.keys(file.files)) extractTree(name + '/' + child, root);
  } else if (file.offset != null) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes(name));
  }
}

function resolve(name) {
  for (const candidate of [name, name + '.js', name + '.json', name + '.cjs']) {
    if (entry(candidate)?.offset != null) return candidate;
  }
  if (!entry(name)?.files) return null;
  const manifest = name + '/package.json';
  if (entry(manifest)?.offset != null) {
    const main = JSON.parse(source(manifest)).main;
    if (main) {
      const target = path.posix.join(name, main);
      if (target !== name) return resolve(target);
    }
  }
  return resolve(name + '/index');
}

function load(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} };
  cache.set(filename, module);
  if (filename.endsWith('.json')) module.exports = JSON.parse(source(filename));
  else {
    const directory = path.posix.dirname(filename);
    const localRequire = specifier => {
      if (isBuiltin(specifier)) return require(specifier);
      if (specifier === 'electron') throw new Error('Electron startup is outside this fixture');
      let target;
      if (specifier.startsWith('.')) target = resolve(path.posix.join(directory, specifier));
      else {
        let from = directory;
        while (!target && from !== '.') {
          target = resolve(path.posix.join(from, 'node_modules', specifier));
          from = path.posix.dirname(from);
        }
        target ||= resolve(path.posix.join('node_modules', specifier));
      }
      if (!target) throw new Error(`Missing packaged dependency ${specifier} from ${filename}`);
      return load(target);
    };
    new Function('require', 'module', 'exports', '__filename', '__dirname', source(filename))(
      localRequire, module, module.exports, filename, directory
    );
  }
  return module.exports;
}

module.exports = { asarPath, extractTree, load, source };
