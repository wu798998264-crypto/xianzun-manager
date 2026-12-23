'use strict';

const manifest = require('../package.json');
const feed = [manifest.build?.publish].flat().find(p => p?.provider === 'github');
const DEFAULT_REPO = feed ? feed.owner + '/' + feed.repo : 'wu798998264-crypto/xianzun-manager';

function failure(error, phase) {
  const text = [error?.statusCode, error?.status, error?.code, error?.message ?? error].join(' ');
  if (/CHECKSUM|SHA(?:256|512)|SIGNATURE|CERTIFICATE_VERIFY|invalid code sign|hash mismatch/i.test(text)) {
    return ['error', '安装包校验失败，已停止更新。请重新检查并下载可信版本。'];
  }
  if (/ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|cannot find latest\.yml/i.test(text)) {
    return ['error', '此版本缺少 Windows 更新清单 latest.yml，请等待发布者补齐文件。'];
  }
  if (/ENOENT.*app-update\.yml|app-update\.yml.*ENOENT/i.test(text)) {
    return ['error', '未找到应用更新配置。请使用完整的 Windows 安装版。'];
  }
  if (/ENOSPC|not enough space/i.test(text)) return ['error', '磁盘空间不足，请清理空间后重新下载。'];
  if (/EACCES|EPERM|access denied/i.test(text)) return ['error', '无法写入更新文件。请检查文件权限或关闭占用文件的程序。'];
  if (/\b(?:403|429)\b|rate limit/i.test(text)) return ['error', 'GitHub 暂时限制访问，请稍后重试或检查仓库访问权限。'];
  if (/ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|net::ERR_|network error|timed out/i.test(text)) {
    return ['error', '无法连接 GitHub，请检查网络后重试。'];
  }
  if (/\b404\b|ERR_UPDATER_NO_PUBLISHED_VERSIONS|No published versions|ERR_UPDATER_LATEST_VERSION_NOT_FOUND/i.test(text)) {
    return phase === 'checking'
      ? ['idle', '暂未找到公开发布的版本，请稍后再试。']
      : ['error', '未找到此版本的安装包，请重新检查更新。'];
  }
  if (/ERR_UPDATER_INVALID_RELEASE_FEED|ERR_UPDATER_INVALID_UPDATE_INFO|ERR_UPDATER_NO_FILES_PROVIDED/i.test(text)) {
    return ['error', '无法识别此版本的更新信息，请等待发布者修复。'];
  }
  if (phase === 'installing') return ['error', '启动安装程序失败，请关闭占用文件的程序后重试。'];
  if (phase === 'downloading') return ['error', '更新下载失败，请检查网络和磁盘空间后重试。'];
  return ['error', '检查更新失败，请稍后重试。'];
}

// The electron-builder generated resources/app-update.yml owns the feed URL.
// The repo field is for display only. Nothing is fetched by this constructor.
function createUpdates({ app, autoUpdater, notify = () => {}, repo = DEFAULT_REPO }) {
  const installed = String(app.getVersion());
  let state = { status: 'idle', message: '当前版本 ' + installed, version: installed, percent: 0, repo };
  let checking = null;
  let downloading = null;
  let installing = false;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.disableWebInstaller = true;

  function getState() { return { ...state }; }
  function publish(status, message, version = state.version, percent = 0) {
    if (state.status !== status || state.message !== message || state.version !== version || state.percent !== percent) {
      state = { status, message, version, percent, repo };
      notify(getState());
    }
    return getState();
  }
  function fail(error) {
    const phase = installing ? 'installing' : state.status;
    installing = false;
    const [status, message] = failure(error, phase);
    return publish(status, message, phase === 'checking' ? installed : state.version);
  }
  function available(info) {
    if (state.status !== 'checking') return;
    const version = String(info?.version || '');
    if (!version) return publish('error', '更新清单缺少版本号，请等待发布者修复。', installed);
    publish('available', '发现新版本 ' + version + '，确认后开始下载。', version);
  }
  function current() {
    if (state.status === 'checking') publish('current', '已是最新版本 ' + installed, installed);
  }
  function ready(info) {
    if (state.status !== 'downloading') return;
    if (info?.version && String(info.version) !== state.version) {
      return publish('error', '下载的版本与发布信息不符，请重新检查更新。');
    }
    return publish('ready', '新版本已下载，保存工作后可重启安装。', state.version, 100);
  }

  autoUpdater.on('update-available', available);
  autoUpdater.on('update-not-available', current);
  autoUpdater.on('download-progress', info => {
    if (state.status !== 'downloading' || !Number.isFinite(info?.percent)) return;
    const percent = Math.max(0, Math.min(100, Math.round(info.percent)));
    publish('downloading', '正在下载 ' + state.version + ' · ' + percent + '%', state.version, percent);
  });
  autoUpdater.on('update-downloaded', ready);
  autoUpdater.on('update-cancelled', () => {
    if (state.status === 'downloading') publish('available', '下载已取消，可重新下载。');
  });
  autoUpdater.on('error', error => {
    if (installing || state.status === 'checking' || state.status === 'downloading') fail(error);
  });

  function check() {
    if (checking) return checking;
    if (!app.isPackaged) return Promise.resolve(publish('idle', '开发环境不检查更新，请使用安装版。', installed));
    if (installing || downloading || state.status === 'ready') return Promise.resolve(getState());
    checking = Promise.resolve().then(() => autoUpdater.checkForUpdates()).then(result => {
      // Electron emits the outcome before settling this promise. Also support
      // adapters that only expose the promise result.
      if (state.status === 'checking') {
        if (result?.isUpdateAvailable === true) available(result.updateInfo || result.versionInfo);
        else if (result?.isUpdateAvailable === false) current();
        else publish('idle', '当前环境无法检查更新，请使用完整安装版。', installed);
      }
      return getState();
    }).catch(error => state.status === 'checking' ? fail(error) : getState())
      .finally(() => { checking = null; });
    publish('checking', '正在检查 GitHub 上的正式版本…', installed);
    return checking;
  }

  function download() {
    if (downloading) return downloading;
    if (state.status !== 'available' || installing || !app.isPackaged) return Promise.resolve(getState());
    downloading = Promise.resolve().then(() => autoUpdater.downloadUpdate()).then(files => {
      if (state.status === 'downloading') {
        if (Array.isArray(files) && files.length) ready();
        else publish('error', '未收到完整安装包，请重新检查更新。');
      }
      return getState();
    }).catch(error => state.status === 'downloading' ? fail(error) : getState())
      .finally(() => { downloading = null; });
    publish('downloading', '正在下载 ' + state.version + ' · 0%', state.version, 0);
    return downloading;
  }

  async function install() {
    if (state.status !== 'ready' || installing || !app.isPackaged) return getState();
    installing = true;
    publish('ready', '正在启动安装程序…', state.version, 100);
    try {
      const result = await autoUpdater.quitAndInstall(false, true);
      if (result === false && installing) return fail(new Error('Installer unavailable'));
    } catch (e) { if (installing) return fail(e); }
    return getState();
  }

  return { getState, check, download, install };
}

module.exports = { createUpdates };

