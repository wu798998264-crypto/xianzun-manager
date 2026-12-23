'use strict';
// No native npm add-on is needed. Target the .NET Framework supplied by Windows.
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
function build() {
  if (process.platform !== 'win32') throw Error('请在 Windows x64 上构建剪贴板助手。');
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
  return output;
}
if (require.main === module) console.log('已生成 '+build());
module.exports = build;
