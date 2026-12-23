'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createUpdates } = require('../src/updates.cjs');
const manifest = require('../package.json');

function mock({ packaged = true, repo } = {}) {
  const app = { isPackaged: packaged, getVersion: () => '1.0.0' };
  const events = [], calls = [];
  const autoUpdater = new EventEmitter();
  autoUpdater.checkForUpdates = async () => {
    calls.push('check');
    const info = { version: '1.1.0' };
    autoUpdater.emit('checking-for-update');
    autoUpdater.emit('update-available', info);
    return { updateInfo: info, isUpdateAvailable: true };
  };
  autoUpdater.downloadUpdate = async () => {
    calls.push('download');
    autoUpdater.emit('download-progress', { percent: 55.9 });
    autoUpdater.emit('update-downloaded', { version:'1.1.0' });
    return ['fake-setup.exe'];
  };
  autoUpdater.quitAndInstall = (...args) => { calls.push(['install', ...args]); };
  const actions = createUpdates({ app, autoUpdater, notify: state => events.push(state), repo });
  return { ...actions, events, calls, autoUpdater };
}

test('打包配置为 GitHub Releases + NSIS，构造和无效调用不联网、不安装', async () => {
  const github = [manifest.build.publish].flat().find(item=>item.provider==='github');
  assert.ok(github?.owner && github?.repo);
  assert.ok(manifest.build.win.target.includes('nsis'));
  const m = mock();
  assert.deepEqual(m.getState(), { status:'idle', message:'当前版本 1.0.0', percent:0,
    repo:github.owner+'/'+github.repo, version:'1.0.0' });
  assert.equal(m.autoUpdater.autoDownload,false);
  assert.equal(m.autoUpdater.autoInstallOnAppQuit,false);
  await m.download();
  await m.install();
  assert.deepEqual(m.calls,[]);
  const snapshot = m.getState(); snapshot.status = 'ready';
  assert.equal(m.getState().status,'idle');
  assert.equal(mock({repo:'example/new'}).getState().repo,'example/new');
});

test('开发态不调用更新器', async () => {
  const m = mock({packaged:false});
  assert.match((await m.check()).message,/开发环境/);
  await m.download(); await m.install();
  assert.deepEqual(m.calls,[]);
});

test('合并并发检查与下载，进度只作用于本次下载，须单独确认重启', async () => {
  const m = mock();
  const checking = m.check();
  assert.equal(checking,m.check());
  assert.equal(m.getState().status,'checking');
  assert.equal((await checking).status,'available');
  assert.equal(m.getState().version,'1.1.0');
  await m.install();
  assert.deepEqual(m.calls,['check']);
  const downloading = m.download();
  assert.equal(downloading,m.download());
  assert.equal(m.getState().status,'downloading');
  await m.check();
  assert.equal((await downloading).status,'ready');
  assert.ok(m.events.some(event=>event.percent===56));
  m.autoUpdater.emit('download-progress',{percent: 10});
  assert.equal(m.getState().percent,100);
  await m.check();
  assert.deepEqual(m.calls,['check','download']);
  await Promise.all([m.install(),m.install()]);
  assert.deepEqual(m.calls,['check','download',['install',false,true]]);
});

test('只给出检查结果或明确事件均支持，低版本不触发下载', async () => {
  const m = mock();
  m.autoUpdater.checkForUpdates = async () => ({isUpdateAvailable:false,updateInfo:{version:'0.9.0'}});
  assert.equal((await m.check()).status, 'current');
  assert.equal(m.getState().version,'1.0.0');
  m.autoUpdater.checkForUpdates = async () => { m.autoUpdater.emit('update-not-available',{version:'1.0.0'}); };
  assert.equal((await m.check()).status,'current');
  m.autoUpdater.checkForUpdates = async () => ({isUpdateAvailable:true,updateInfo:{version:'1.2.0'}});
  assert.equal((await m.check()).version,'1.2.0');
  assert.equal(m.getState().status,'available');
  assert.deepEqual(m.calls,[]);
});

test('空发布、缺清单、网络中断、限流给出不同提示；事件和拒绝不重复提示', async () => {
  const m = mock();
  for (const [code, status, label] of [[404,'idle',/暂无|暂未/],['ERR_UPDATER_NO_PUBLISHED_VERSIONS','idle',/公开发布/],
    ['ERR_UPDATER_CHANNEL_FILE_NOT_FOUND','error',/latest\.yml/],['ENOTFOUND','error',/网络/],[429,'error',/限制/]]) {
    const before = m.events.length;
    m.autoUpdater.checkForUpdates = async () => {
      const error = Object.assign(new Error('private debug details'), {code});
      m.autoUpdater.emit('error',error);
      throw error;
    };
    const state = await m.check();
    assert.equal(state.status,status);
    assert.match(state.message,label);
    assert.doesNotMatch(state.message,/private debug/);
    assert.equal(m.events.length-before,2);
  }
});

test('校验失败、版本错配、无安装文件均不可安装', async () => {
  const m = mock();
  m.autoUpdater.downloadUpdate = async () => { throw new Error('sha512 checksum mismatch'); };
  await m.check();
  assert.match((await m.download()).message,/校验失败/);
  await m.install();
  await m.check();
  m.autoUpdater.downloadUpdate = async () => {
    m.autoUpdater.emit('update-downloaded',{version:'1.0.1'});
    return ['untrusted.exe'];
  };
  assert.equal((await m.download()).status,'error');
  await m.install();
  await m.check();
  m.autoUpdater.downloadUpdate = async () => [];
  assert.equal((await m.download()).status,'error');
  await m.install();
  assert.deepEqual(m.calls,['check','check','check']);
});

test('安装程序错误反馈到界面，允许重新检查', async () => {
  const m = mock();
  await m.check(); await m.download();
  m.autoUpdater.quitAndInstall = () => { m.autoUpdater.emit('error',new Error('Could not launch')); };
  assert.match((await m.install()).message,/启动安装程序失败/);
  assert.equal((await m.check()).status,'available');
});

