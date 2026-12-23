'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { gunzipSync } = require('node:zlib');
const asar = require('@electron/asar');
const yaml = require('js-yaml');
const { notices } = require('./media-notices.cjs');
const pkg = require('../package.json');
const root = path.resolve(__dirname, '..');
const release = path.resolve(root, pkg.build.directories.output);
const unpacked = path.join(release, 'win-unpacked');
const resources = path.join(unpacked, 'resources');
const archive = path.join(resources, 'app.asar');
const get = name => asar.extractFile(archive, path.normalize(name));
const config = file => yaml.load(fs.readFileSync(file, 'utf8'), { schema: yaml.JSON_SCHEMA });
const normalize = name => name.replaceAll('\\', '/').replace(/^\/+/, '');
const digest = (file, algorithm = 'sha256', format = 'hex') => {
  const hash = createHash(algorithm);
  const buf = Buffer.alloc(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return hash.digest(format);
};

function filesAt(folder, prefix = '') {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const name = prefix + entry.name;
    assert.ok(!entry.isSymbolicLink(), '不应包含符号链接 ' + name);
    if (entry.isDirectory()) return filesAt(path.join(folder, entry.name), name + '/');
    assert.ok(entry.isFile(), '不是普通文件 ' + name);
    return [name];
  }).sort();
}

function windowsBinary(file, x64 = true) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(4096);
  try { assert.ok(fs.readSync(fd, buf, 0, buf.length, 0) >= 512, file); }
  finally { fs.closeSync(fd); }
  assert.equal(buf.toString('ascii', 0, 2), 'MZ', file);
  const pe = buf.readUInt32LE(60);
  assert.equal(buf.readUInt32LE(pe), 0x4550, file);
  if (x64) assert.equal(buf.readUInt16LE(pe + 4), 0x8664, '应为 Windows x64 程序 ' + file);
}

function checkSource() {
  const entries = asar.listPackage(archive).map(normalize);
  const source = filesAt(path.join(root, 'src'), 'src/');
  const packaged = [];
  for (const name of entries) {
    assert.ok(!name || name === 'package.json' || ['src', 'node_modules'].includes(name.split('/')[0]), '意外的 ASAR 条目 ' + name);
    if (!name.startsWith('src/')) continue;
    const info = asar.statFile(archive, path.normalize(name), false);
    if (info.files) continue;
    assert.ok(!info.unpacked && !info.link && !name.split('/').includes('..'), '非法源码条目 ' + name);
    packaged.push(name);
  }
  assert.deepEqual(packaged.sort(), source, 'ASAR 内 src 文件集合与本地源码不一致');
  for (const name of source) {
    assert.doesNotMatch(name, /(^|\/)(samples?|examples?|animate)(?:[./]|$)/i, '仍含旧版模块 ' + name);
    const bytes = get(name);
    assert.ok(bytes.equals(fs.readFileSync(path.join(root, name))), name + ' 与本地源码不一致');
    if (/\.(?:js|cjs|mjs|html|css)$/i.test(name) && !name.endsWith('/icons.js')) {
      assert.doesNotMatch(bytes.toString('utf8'), /showAnimate\b|runAnimate\b|pickAnimate\b|stopAnimate\b|createAnimate\b|\.jsfl\b|AN\s*素材导图|示例素材库|示例素材\s*[　/]|内置示例|showSamples\b|state\.sample\b/i, '仍含旧工程或示例入口 ' + name);
    }
  }
  const manifest = JSON.parse(get('package.json'));
  for (const key of ['name', 'version', 'main']) assert.equal(manifest[key], pkg[key], '包信息不一致 ' + key);
  assert.deepEqual(manifest.dependencies, pkg.dependencies, '运行依赖与源码配置不一致');
  for (const key of Object.keys(pkg.dependencies)) {
    assert.ok(entries.includes('node_modules/' + key + '/package.json'), '运行依赖缺失 ' + key);
  }
  for (const module of ['gifenc', 'ffmpeg-static']) {
    assert.ok(!entries.includes('node_modules/' + module + '/package.json'), 'ASAR 中存在冗余模块 ' + module);
  }
  const { classify, ALL_EXTENSIONS } = require('../src/formats.cjs');
  for (const ext of ['fla', 'xfl', 'ai', 'aep', 'prproj', 'blend', 'jsfl']) {
    assert.ok(!classify(ext) && !ALL_EXTENSIONS.has(ext), '仍在索引旧工程格式 ' + ext);
  }
  return { entries: entries.length, sourceFiles: source.length, extensions: ALL_EXTENSIONS.size };
}

function checkResources() {
  windowsBinary(path.join(unpacked, pkg.build.win.executableName + '.exe'));
  for (const name of fs.readdirSync(resources)) {
    assert.doesNotMatch(name, /^(?:samples?|examples?|animate)(?:\.|$)/i, '安装资源中仍有示例或旧模块 ' + name);
  }
  const compare = (src, target) => {
    const local = path.join(root, src);
    const bundled = path.join(resources, target);
    windowsBinary(bundled);
    const sha = digest(bundled);
    assert.equal(sha, digest(local), '二进制资源与构建输入不一致 ' + target);
    return sha;
  };
  const helper = compare('build/ClipboardBridge.exe', 'ClipboardBridge.exe');
  const ffmpeg = compare('node_modules/ffmpeg-static/ffmpeg.exe', 'media/ffmpeg.exe');
  const expected = notices();
  assert.deepEqual(filesAt(path.join(resources, 'media')), ['ffmpeg.exe', ...Object.keys(expected)].sort(), '媒体资源清单不一致');
  for (const [name, bytes] of Object.entries(expected)) {
    assert.ok(fs.readFileSync(path.join(resources, 'media', name)).equals(bytes), 'FFmpeg 许可或来源说明不一致 ' + name);
  }
  return { helper, ffmpeg };
}

function checkUpdater() {
  const updater = config(path.join(resources, 'app-update.yml'));
  const feed = [pkg.build.publish].flat().find(p => p.provider === 'github');
  assert.ok(feed, '缺少 GitHub 更新源');
  for (const key of ['owner', 'repo', 'provider', 'releaseType']) {
    assert.equal(updater[key], feed[key], 'app-update.yml 更新配置错误 ' + key);
  }
  assert.equal(updater.updaterCacheDirName, pkg.name + '-updater');
  assert.equal(updater.owner + '/' + updater.repo, 'wu798998264-crypto/xianzun-manager');
  assert.equal(JSON.parse(get('src/release.json')).repo, updater.owner + '/' + updater.repo);
  return updater;
}

// Match electron-builder's v2 blockmap by checking each actual block, without
// overwriting, regenerating or launching the installer.
function verifyBlockmap(file) {
  const { blake2b } = createRequire(require.resolve('app-builder-lib'))('@noble/hashes/blake2.js');
  const map = JSON.parse(gunzipSync(fs.readFileSync(file + '.blockmap'), { maxOutputLength: 64 * 1024 * 1024 }));
  assert.equal(String(map.version), '2');
  assert.equal(map.files.length, 1);
  const entry = map.files[0];
  assert.equal(entry.name, 'file');
  assert.equal(entry.offset, 0);
  assert.ok(Array.isArray(entry.sizes) && entry.sizes.length > 0);
  assert.equal(entry.sizes.length, entry.checksums.length);
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    let offset = 0;
    for (const [i, size] of entry.sizes.entries()) {
      assert.ok(Number.isSafeInteger(size) && size > 0 && size <= buffer.length, '无效分块 ' + i);
      assert.equal(fs.readSync(fd, buffer, 0, size, offset), size, '安装包分块被截断 ' + i);
      const checksum = Buffer.from(blake2b(buffer.subarray(0, size), { dkLen: 18 })).toString('base64');
      assert.equal(checksum, entry.checksums[i], '安装包分块校验失败 ' + i);
      offset += size;
    }
    assert.equal(offset, fs.fstatSync(fd).size, 'blockmap 未覆盖完整安装包');
  } finally { fs.closeSync(fd); }
  return entry.sizes.length;
}

function checkInstaller() {
  const name = pkg.build.nsis.artifactName.replace('$' + '{version}', pkg.version);
  assert.equal(name, 'XianzunManager-Setup-' + pkg.version + '-x64.exe');
  const file = path.join(release, name);
  windowsBinary(file, false);
  const latest = config(path.join(release, 'latest.yml'));
  assert.equal(latest.version, pkg.version);
  assert.equal(latest.path, name);
  assert.equal(latest.files.length, 1);
  assert.equal(latest.files[0].url, name);
  assert.ok(Number.isFinite(Date.parse(latest.releaseDate)), '无效的更新发布日期');
  const size = fs.statSync(file).size;
  const sha512 = digest(file, 'sha512', 'base64');
  assert.equal(latest.files[0].size, size);
  assert.equal(latest.files[0].sha512, sha512);
  assert.equal(latest.sha512, sha512);
  return { name, size, sha256: digest(file), sha512, blocks: verifyBlockmap(file) };
}

if (require.main === module) {
  const result = { ...checkSource(), ...checkResources(), updateConfig: checkUpdater(), ...checkInstaller() };
  console.log(JSON.stringify({ ...result, samples: 0, release: 'PASS' }, null, 2));
}
module.exports = { verifyBlockmap, checkSource, checkResources, checkUpdater, checkInstaller };
