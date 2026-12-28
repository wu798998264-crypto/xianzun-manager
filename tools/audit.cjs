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
  for (const file of ['src/managed-library.cjs','src/library-actions.cjs','src/library-folders.cjs','src/chat-drop.cjs']) {
    assert.ok(source.includes(file), '缺少素材库模块 ' + file);
  }
  assert.deepEqual(source.filter(f => f.startsWith('src/ui/developer/')), ['src/ui/developer/avatar.jpg','src/ui/developer/wechat.png']);
  assert.equal(createHash('sha256').update(get('src/ui/developer/wechat.png')).digest('hex'), '3b2d9b937a5cb772d982e0682fd2a3bb8fcf068aeb95e8c482db8bfc91e2f98b', '赞助码不是已核对的微信收款码');
  assert.equal(createHash('sha256').update(get('src/ui/developer/avatar.jpg')).digest('hex'), 'e03c7d016d35e8876a6eff8a83689fe75c6c7ef6dec3df15078c5702f1ca6f4f');
  assert.ok(get('src/ui/index.html').toString('utf8').includes('<title>至极管理器</title>'));
  assert.deepEqual(source.filter(file=>/^src\/(?:compact-window\.cjs|ui\/compact\.(?:html|css|js))$/.test(file)),[],'安装包中仍含旧悬浮条文件');
  assert.doesNotMatch(get('src/ui/index.html').toString('utf8'),/foldWindow|fold-window|悬浮条/);
  assert.doesNotMatch(get('src/main.cjs').toString('utf8'),/createCompactWindows|compact-window|compact\.fold\b/);
  for(const file of ['src/launcher.cjs','src/launcher-preload.cjs','src/ui/launcher.js','src/ui/launcher.css'])
    assert.ok(source.includes(file),'缺少悬浮按钮组件 '+file);
  assert.ok(get('src/ui/launcher.html').toString('utf8').includes('aria-label="打开至极管理器"'));
  assert.ok(get('src/window-manager.cjs').toString('utf8').includes("tray.setToolTip('至极管理器')"));
  for (const file of source.filter(f => /[.](?:html|cjs|js|css|json)$/.test(f))) assert.doesNotMatch(get(file).toString('utf8'),/仙尊管理器|智窗|智创管理器|支付宝|alipay|CLBF520/i,file+' 含非本版信息');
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
    assert.ok(!classify(ext) && !ALL_EXTENSIONS.has(ext), '通用文件被错误识别为可预览媒体 ' + ext);
  }
  return { entries: entries.length, sourceFiles: source.length, extensions: ALL_EXTENSIONS.size };
}

function checkResources() {
  windowsBinary(path.join(unpacked, pkg.build.win.executableName + '.exe'));
  assert.equal(pkg.build.productName, '至极管理器');
  assert.equal(pkg.build.nsis.shortcutName, '至极管理器');
  assert.equal(pkg.build.win.executableName, 'ZhichuangManager');
  assert.equal(pkg.build.appId,'com.wu798998264.xianzunmanager');
  assert.equal(pkg.build.nsis.guid, '3ca1d2d0-bfe5-55b3-aae7-7325bc42fa30');
  assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false);
  assert.ok(fs.readFileSync(path.join(resources, 'THIRD-PARTY-MIT.txt')).equals(fs.readFileSync(path.join(root, 'licenses/third-party-MIT.txt'))));
  assert.equal(pkg.author, pkg.build.publish[0].owner);
  assert.ok(get('src/main.cjs').toString('utf8').includes("app.setAppUserModelId('" + pkg.build.appId + "')"));
  const ico = fs.readFileSync(path.join(root, 'build', 'icon.ico'));
  assert.equal(pkg.build.nsis.installerIcon, pkg.build.win.icon);
  assert.equal(pkg.build.nsis.uninstallerIcon, pkg.build.win.icon);
  const exe = fs.readFileSync(path.join(unpacked, pkg.build.win.executableName + '.exe'));
  const sizes = [];
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const pos = 6 + i * 16;
    const start = ico.readUInt32LE(pos + 12), length = ico.readUInt32LE(pos + 8);
    const encoded = ico.subarray(start, start + length);
    const png = require('pngjs').PNG.sync.read(encoded);
    assert.ok(png.alpha && png.width === png.height && png.width === (ico[pos] || 256));
    assert.equal(png.data[3], 0, '图标角落需要透明');
    assert.ok(exe.includes(encoded), '主程序缺少图标尺寸 ' + png.width);
    if (png.width === 256) assert.ok(get('src/ui/icon.png').equals(encoded));
    sizes.push(png.width);
  }
  assert.deepEqual(sizes, [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]);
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
  const indexer = compare('build/LibraryIndex.exe', 'LibraryIndex.exe');
  const ffmpeg = compare('node_modules/ffmpeg-static/ffmpeg.exe', 'media/ffmpeg.exe');
  const expected = notices();
  assert.deepEqual(filesAt(path.join(resources, 'media')), ['ffmpeg.exe', ...Object.keys(expected)].sort(), '媒体资源清单不一致');
  for (const [name, bytes] of Object.entries(expected)) {
    assert.ok(fs.readFileSync(path.join(resources, 'media', name)).equals(bytes), 'FFmpeg 许可或来源说明不一致 ' + name);
  }
  return { helper, indexer, ffmpeg, iconSizes: sizes };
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
  assert.equal(name, 'ZhijiManager-Setup-' + pkg.version + '-x64.exe');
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
