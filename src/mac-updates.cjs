'use strict';

// An ad-hoc signature is not a Developer ID. Download the public universal
// DMG and verify its GitHub digest. Only a user action can open it in Finder.
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');

const artifact = 'ZhichuangManager-Mac.dmg';
const stable = /^v?(\d+)\.(\d+)\.(\d+)$/;
function isNewer(tag, current) {
  const a = stable.exec(tag), b = stable.exec(current);
  if (!a || !b) return false;
  for (let i=1;i<=3;i++) if (+a[i] !== +b[i]) return +a[i] > +b[i];
  return false;
}
function retryable(error) {
  const reason = [error.code, error.cause?.code, error.message].join(' ');
  return /ETIMEDOUT|ECONN|ENOTFOUND|EAI_AGAIN|ENET|EHOST|EPIPE|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT)|ERR_STREAM_PREMATURE_CLOSE|terminated|fetch failed|network error|net::ERR_(?:CONNECTION|TIMED_OUT|INTERNET|NETWORK|NAME_NOT_RESOLVED|HTTP2|QUIC|CONTENT_LENGTH_MISMATCH|INCOMPLETE_CHUNKED_ENCODING)|GitHub (?:408|429|5\d\d)/i.test(reason);
}
function macProvider({ app, repo, shell, fetch: request = globalThis.fetch, downloadFetch = request,
                       idleMs = 90_000, retries = 3, retryDelayMs = 1000 }) {
  const api = new EventEmitter();
  let target = null, ready = null;
  const opts = { headers: { 'User-Agent':'ZhichuangManager/' + app.getVersion(), Accept:'application/vnd.github+json' } };
  async function verify(file, asset) {
    const stat = await fs.promises.lstat(file);
    if (!stat.isFile() || stat.size !== asset.size) throw Error('SHA256 size mismatch');
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    if (hash.digest('hex') !== asset.digest) throw Error('SHA256 checksum mismatch');
  }
  api.checkForUpdates = async () => {
    target = null;
    const res = await request('https://api.github.com/repos/'+repo+'/releases/latest', {
      ...opts, signal:AbortSignal.timeout(25000), redirect:'error'
    });
    if (!res.ok) throw Error('GitHub '+res.status);
    const info = await res.json();
    const tag = info.tag_name;
    if (info.draft || info.prerelease || !stable.test(tag)) throw Error('ERR_UPDATER_INVALID_RELEASE_FEED');
    if (!isNewer(tag,app.getVersion())) return {isUpdateAvailable:false};
    const asset = info.assets?.find(a => a.name === artifact);
    if (!asset || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > 1024**3 ||
        !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) throw Error('ERR_UPDATER_NO_FILES_PROVIDED');
    const version = tag.replace(/^v/,'');
    target = { version, size:asset.size, digest:asset.digest.slice(7),
      url:'https://github.com/'+repo+'/releases/download/'+tag+'/'+artifact };
    return { isUpdateAvailable:true, updateInfo:{version,releaseNotes:info.body,releaseDate:info.published_at,files:[{size:asset.size}]} };
  };
  api.downloadUpdate = async () => {
    if (!target) throw Error('ERR_UPDATER_NO_FILES_PROVIDED');
    const asset = target;
    const base = path.join(app.getPath('userData'),'updates');
    await fs.promises.mkdir(base,{recursive:true});
    const output = path.join(base,'ZhichuangManager-'+asset.version+'.dmg');
    const part = output+'.'+randomUUID()+'.part';
    const finish = () => {
      ready = { file:output, asset };
      api.emit('update-downloaded',{version:asset.version});
      return [output];
    };
    try { await verify(output,asset); return finish(); } catch { /* missing or incomplete cache */ }
    let size = 0, last = -1;
    // Advance the offset only after each write. A failed response may have
    // delivered bytes to the network buffer that never reached the file.
    async function transfer(file) {
      const controller = new AbortController();
      const stalled = Object.assign(Error('No progress while downloading the Mac update'),{code:'ETIMEDOUT'});
      const timer = setTimeout(()=>controller.abort(stalled),idleMs);
      timer.unref();
      try {
        const response = await downloadFetch(asset.url,{
          signal:controller.signal, credentials:'omit', cache:'no-store',
          headers:size ? {Range:'bytes='+size+'-'} : {}
        });
        if (!response.ok || !response.body) throw Error('GitHub '+response.status);
        if (response.status === 206) {
          const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range'));
          if (!range || +range[1] !== size || +range[2] !== asset.size-1 || +range[3] !== asset.size)
            throw Error('SHA256 invalid response range');
        } else if (response.status === 200) {
          // A proxy may ignore Range. Never append a full response to a prefix.
          if (size) { await file.truncate(0); size=0; }
        } else throw Error('GitHub '+response.status);
        timer.refresh();
        for await (const chunk of Readable.fromWeb(response.body,{signal:controller.signal})) {
          if (!chunk.length) continue;
          timer.refresh();
          if (size+chunk.length > asset.size) throw Error('SHA256 size mismatch');
          for (let offset=0; offset<chunk.length;) {
            const {bytesWritten} = await file.write(chunk,offset,chunk.length-offset,size);
            if (!bytesWritten) throw Error('Could not write the Mac update');
            size+=bytesWritten; offset+=bytesWritten;
          }
          const percent=Math.floor(size*100/asset.size);
          if (last !== percent) { last=percent; api.emit('download-progress',{percent}); }
        }
        if (size !== asset.size) throw Object.assign(Error('Incomplete response'),{code:'ECONNRESET'});
      } catch (error) {
        if (controller.signal.reason === stalled) throw stalled;
        controller.abort();
        throw error;
      } finally { clearTimeout(timer); }
    }
    try {
      const file = await fs.promises.open(part,'wx',0o600);
      try {
        for (let attempt=0;;attempt++) {
          try { await transfer(file); break; }
          catch (error) {
            if (!retryable(error)) throw error;
            if (size === asset.size) break;
            if (attempt >= retries) throw error;
            await delay(retryDelayMs*2**attempt);
          }
        }
      } finally { await file.close(); }
      // Check the assembled file against this release before exposing it.
      await verify(part,asset);
      await fs.promises.rename(part,output);
      return finish();
    } finally {
      await fs.promises.unlink(part).catch(()=>{});
    }
  };
  api.openDiskImage = async version => {
    if (!ready || version !== ready.asset.version) throw Error('请先下载新版安装包');
    await verify(ready.file,ready.asset);
    const err = await shell.openPath(ready.file);
    if (err) { shell.showItemInFolder(ready.file); throw Error('无法打开磁盘映像，请在访达中查看'); }
  };
  return api;
}

module.exports = { macProvider, isNewer, artifact };
