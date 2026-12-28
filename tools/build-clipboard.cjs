'use strict';
// No native npm add-on is needed. Target the .NET Framework supplied by Windows.
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
function build() {
  if (process.platform === 'darwin') return require('./mac/build.cjs').helpers();
  if (process.platform !== 'win32') throw Error('请在 Windows x64 或 macOS 上构建本机助手。');
  const base = path.resolve(__dirname,'..');
  const framework = path.join(process.env.SystemRoot || 'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319');
  const source = path.join(base,'tools','ClipboardBridge.cs');
  const output = path.join(base,'build','ClipboardBridge.exe');
  fs.mkdirSync(path.dirname(output),{recursive:true});
  execFileSync(path.join(framework,'csc.exe'), [
    '/nologo','/codepage:65001','/optimize+','/target:exe','/platform:x64',
    '/reference:'+path.join(framework,'WPF','WindowsBase.dll'),
    '/reference:'+path.join(framework,'WPF','PresentationCore.dll'),
    '/reference:'+path.join(framework,'System.Xaml.dll'),'/out:'+output,source,
  ],{windowsHide:true,stdio:'inherit'});
  execFileSync(path.join(framework,'csc.exe'), [
    '/nologo','/codepage:65001','/optimize+','/target:exe','/platform:x64',
    '/out:'+path.join(base,'build','LibraryIndex.exe'),path.join(base,'tools','LibraryIndex.cs'),
  ],{windowsHide:true,stdio:'inherit'});
  return output;
}
if (require.main === module) { build(); console.log('已生成剪贴板与目录扫描助手'); }
module.exports = build;
