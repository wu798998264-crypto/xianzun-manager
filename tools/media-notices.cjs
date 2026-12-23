'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const distribution = path.join(root, 'node_modules', 'ffmpeg-static');
const out = path.join(root, 'build', 'media-notices');

function notices() {
  const source = name => fs.readFileSync(path.join(distribution, name));
  const pkg = JSON.parse(source('package.json'));
  const readme = source('ffmpeg.exe.README');
  const license = source('ffmpeg.exe.LICENSE');
  const config = pkg['ffmpeg-static'];
  const tag = config['binary-release-tag'];
  const docs = readme.toString('utf8');
  const version = docs.match(/^Version:\s*([^\r\n]+)/m)?.[1].trim();
  const commit = docs.match(/^Source Code:\s*(https:\/\/github\.com\/FFmpeg\/FFmpeg\/commit\/[a-f0-9]+)/mi)?.[1];
  const release = version?.split('-')[0];
  assert.equal(pkg.version, require('../package.json').devDependencies['ffmpeg-static'], 'ffmpeg-static 依赖版本不匹配');
  assert.match(docs, /FFmpeg 64-bit static Windows build from www\.gyan\.dev/i);
  assert.match(docs, /^License:\s*GPL v3\s*$/mi);
  assert.match(license.toString('utf8'), /GNU GENERAL PUBLIC LICENSE\s+Version 3,/);
  assert.match(release || '', /^\d+\.\d+(?:\.\d+)?$/);
  assert.equal(tag, 'b' + release, 'FFmpeg 发行标签与自带 README 不一致');
  assert.ok(commit, '未找到完整的 FFmpeg 上游提交链接');
  const binary = source('ffmpeg.exe');
  assert.equal(binary.toString('ascii', 0, 2), 'MZ');
  const sha256 = createHash('sha256').update(binary).digest('hex');
  const base = 'https://github.com/eugeneware/ffmpeg-static/releases/download/' + tag;
  const notice = [
    '仙尊管理器 · FFmpeg 第三方组件说明',
    '',
    '本目录随附 FFmpeg Windows x64 静态构建，用于本地媒体缩略图和兼容预览。',
    '应用以单独的子进程调用 ffmpeg.exe，发行时未修改该二进制文件。',
    'FFmpeg Copyright (c) 2000-2023 the FFmpeg developers.',
    'FFmpeg 版本　' + version,
    '发布组件　ffmpeg-static ' + pkg.version + ' / ' + tag + ' / win32-x64',
    '二进制 SHA-256　' + sha256,
    '',
    '随附组件按 GNU General Public License version 3 (GPL v3) 发布。',
    '完整许可文本见 ffmpeg.exe.LICENSE。构建配置、外部库和编解码器清单见 ffmpeg.exe.README。',
    '此组件不提供任何担保，具体条款见许可文本。',
    '',
    'FFmpeg 项目　https://ffmpeg.org/',
    '上游源码提交　' + commit,
    '上游发行版源码　https://ffmpeg.org/releases/ffmpeg-' + release + '.tar.xz',
    'Windows 构建提供者　https://www.gyan.dev/ffmpeg/builds/',
    '分发项目　https://github.com/eugeneware/ffmpeg-static/releases/tag/' + tag,
    '二进制归档　' + base + '/ffmpeg-win32-x64.gz',
    '构建说明　' + base + '/win32-x64.README',
    '许可原文　' + base + '/win32-x64.LICENSE',
    '',
  ].join('\r\n');
  return {
    'ffmpeg.exe.LICENSE': license,
    'ffmpeg.exe.README': readme,
    'NOTICE.txt': Buffer.from(notice, 'utf8'),
  };
}

if (require.main === module) {
  const files = notices();
  fs.mkdirSync(out, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(out, name), bytes);
  console.log('已准备 FFmpeg 许可和来源说明　' + Object.keys(files).join('、'));
}
module.exports = { notices };
