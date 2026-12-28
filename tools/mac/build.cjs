'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { gunzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname,'../..');
const build = path.join(root,'build');
const release = path.join(root,'release');
const pkg = require('../../package.json');
const { artifact } = require('../../src/mac-updates.cjs');
const run = (cmd,args) => execFileSync(cmd,args,{cwd:root,stdio:'inherit'});
const read = (cmd,args) => execFileSync(cmd,args,{cwd:root,encoding:'utf8'}).trim();
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const architectures = ['arm64','x86_64'];
function combine(inputs,file) {
  run('lipo',['-create',...inputs,'-output',file]);
  fs.chmodSync(file,0o755);
  assert.deepEqual(read('lipo',['-archs',file]).split(/\s+/).sort(),architectures,file);
}
function helpers() {
  assert.equal(process.platform,'darwin');
  fs.mkdirSync(build,{recursive:true});
  for(const name of ['LibraryIndex','ClipboardBridge']){
    const paths=architectures.map(arch=>{
      const output=path.join(build,name+'-'+arch);
      run('xcrun',['swiftc','-O','-target',arch+'-apple-macos13.0',path.join(__dirname,name+'.swift'),'-o',output]);
      return output;
    });
    combine(paths,path.join(build,name));
    run('codesign',['--force','--sign','-','--timestamp=none',path.join(build,name)]);
  }
}
const upstream='https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/';
const inputs={
  'ffmpeg-darwin-arm64.gz':'8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa',
  'ffmpeg-darwin-x64.gz':'929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106',
  'darwin-arm64.LICENSE':'cb48bf09a11f5fb576cddb0431c8f5ed0a60157a9ec942adffc13907cbe083f2',
  'darwin-arm64.README':'05ba4b92c96605434b1aaae3eedf5a2c280c9607bf78ffca9a5b536d9af2dc6a',
  'darwin-x64.LICENSE':'2e1d16c72fd74e12063776371da757322f8b77589386532f4fd8634bde7de1af',
  'darwin-x64.README':'e88a0325f8e5b75210355e37341824f074d3cd82def2125be54c914b62848a36'
};
function media(target) {
  fs.mkdirSync(target,{recursive:true});
  const archives=[];
  for(const [name,digest] of Object.entries(inputs)){
    const file=path.join(build,name);
    if(!fs.existsSync(file)||hash(fs.readFileSync(file))!==digest)
      run('curl',['-fsSL','--retry','4','--max-time','180',upstream+name,'-o',file]);
    const bytes=fs.readFileSync(file);
    assert.equal(hash(bytes),digest,name+' SHA-256');
    if(name.endsWith('.gz')){
      const binary=file.slice(0,-3);
      fs.writeFileSync(binary,gunzipSync(bytes,{maxOutputLength:150*1024**2}));
      archives.push(binary);
    }else fs.copyFileSync(file,path.join(target,name));
  }
  const executable=path.join(target,'ffmpeg');
  combine(archives,executable);
  run('codesign',['--force','--sign','-','--timestamp=none',executable]);
  const details=read(executable,['-version']);
  const notices=[
    '至极管理器 · Mac 通用版 · FFmpeg', '',
    '应用通过独立的本机进程生成预览。两个上游架构使用 lipo 合并，随应用作本地签名。',
    'FFmpeg Copyright (c) the FFmpeg developers. 具体许可与构建信息见随附的 LICENSE 和 README。',
    '上游发布页 https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1',
    'FFmpeg 源码 https://ffmpeg.org/releases/ 和 https://git.ffmpeg.org/ffmpeg.git',
    '构建来源 https://github.com/eugeneware/ffmpeg-static/tree/master/build',
    ...Object.keys(inputs).map(n=>upstream+n+'  SHA-256 '+inputs[n]),'',details,'',
  ];
  fs.writeFileSync(path.join(target,'NOTICE.txt'),notices.join('\n'));
  // The binary builds can use GPL codecs. Ship the full text in addition
  // to each build's upstream license and configuration.
  const full=path.join(target,'GPL-3.0.txt');
  run('curl',['-fsSL','--retry','3','--max-time','60',
    'https://raw.githubusercontent.com/FFmpeg/FFmpeg/n8.0/COPYING.GPLv3','-o',full]);
  assert.match(fs.readFileSync(full,'utf8'),/GNU GENERAL PUBLIC LICENSE\s+Version 3,/);
}
function packageMac(){
  assert.equal(process.platform,'darwin');
  require('../prepare.cjs');
  helpers();
  run(process.execPath,[path.join(root,'node_modules','electron-builder','cli.js'),
    '--mac','dir','--universal','--publish','never']);
  const appName=pkg.build.productName+'.app';
  const bundle=path.join(release,'mac-universal',appName);
  const contents=path.join(bundle,'Contents'),resources=path.join(contents,'Resources');
  assert.ok(fs.existsSync(path.join(resources,'app.asar')));
  for(const name of ['ClipboardBridge','LibraryIndex']){
    fs.copyFileSync(path.join(build,name),path.join(resources,name));
    fs.chmodSync(path.join(resources,name),0o755);
  }
  media(path.join(resources,'media'));
  for(const file of ['ClipboardBridge','LibraryIndex','media/ffmpeg'])
    run('codesign',['--force','--sign','-','--timestamp=none',path.join(resources,file)]);
  run('codesign',['--force','--deep','--sign','-','--timestamp=none',bundle]);
  run('codesign',['--verify','--deep','--strict','--verbose=2',bundle]);
  const stage=fs.mkdtempSync(path.join(build,'dmg-stage-'));
  run('ditto',[bundle,path.join(stage,appName)]);
  fs.symlinkSync('/Applications',path.join(stage,'Applications'));
  const dmg=path.join(release,artifact);
  run('hdiutil',['create','-quiet','-ov','-volname',pkg.build.productName,'-format','UDZO',
    '-fs','HFS+','-srcfolder',stage,dmg]);
  run('hdiutil',['verify','-quiet',dmg]);
  console.log(JSON.stringify({name:artifact,version:pkg.version,size:fs.statSync(dmg).size,sha256:hash(fs.readFileSync(dmg))}));
}
if(require.main===module)packageMac();
module.exports={helpers};
