'use strict';

// Offline renderer QA. No app executable, Electron APIs, real user libraries,
// system clipboard, network requests or clipboard/drag events outside Chrome.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { PNG } = require('pngjs');
const ffmpegPath = require('ffmpeg-static');
const { IMAGE_EXTENSIONS,AUDIO_EXTENSIONS,VIDEO_EXTENSIONS }=require('../src/formats.cjs');
const formats={asset:[...IMAGE_EXTENSIONS],audio:[...AUDIO_EXTENSIONS],video:[...VIDEO_EXTENSIONS]};
const { createLibrary } = require('../src/library.cjs');
const { createMedia } = require('../src/media.cjs');
const { repo } = require('../src/release.json');
const { version } = require('../package.json');
const { chromium } = require(process.env.PREVIEW_PLAYWRIGHT || 'playwright');
const executablePath = process.env.PREVIEW_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const base = path.resolve(__dirname, '..');
const ui = path.join(base, 'src', 'ui');
const output = path.join(base, 'qa-output');
const fixtures = path.join(output, 'fixtures');
const cacheDir = path.join(fixtures, 'cache');
const origin = 'http://127.0.0.1:48726'; // Playwright intercepts all URLs. No server.
const mime = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8',
  '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg',
  '.webp':'image/webp', '.gif':'image/gif', '.woff2':'font/woff2', '.woff':'font/woff',
};
const views = [
  ['empty',1400,900,'top','light'], ['light',1440,900,'left','light'],
  ['dark',1440,900,'left','dark'], ['compact',900,570,'left','light'],
  ['top',1440,900,'top','light'], ['right',1440,900,'right','light'],
];

// Small deterministic, self-generated fixtures. Only QA scans these folders.
// No stock files or samples are distributed in the actual app.
function landscape(seed) {
  const palette = [
    ['3f5c82','ffcea3','fffae2','765370','131f39'],
    ['101941','899bdb','feedd1','414477','121732'],
    ['578d8f','ffebc4','ffffdf','507d74','072f38'],
    ['a55047','ffc585','ffe3aa','aa5e43','451e35'],
    ['7193b7','ecdfd7','fff4e3','728fa5','193c5a'],
    ['665687','f6b7a0','fff8dc','89638e','332654'],
  ][seed % 6].map(hex => hex.match(/../g).map(n => parseInt(n, 16)));
  const w=640, h=360, png = new PNG({width:w,height:h});
  const mix=(a,b,t)=>a.map((v,k)=>v+(b[k]-v)*Math.min(1,Math.max(0,t)));
  const [sky,haze,sun,hill,ground]=palette;
  let n=seed+1;
  const rand=()=>((n=Math.imul(1664525,n)+1013904223>>>0)/4294967296);
  const cx=165+(seed*147)%320, cy=99+(seed*17)%60;
  for(let x=0;x<w;x++) {
    const ridges=Array.from({length:5},(_,l)=>{
      const f=x/65+seed*2+l*3.7;
      return 175+l*35+30*Math.cos(f*0.75)+11*Math.sin(f*3)+4*Math.cos(f*7)+rand()*3;
    });
    for(let y=0;y<h;y++) {
      const d=Math.hypot(x-cx,y-cy);
      let c=mix(sky,haze,y/215);
      c=mix(c,sun,d<40?1:Math.exp(-(d-40)/35)*0.22);
      if(seed%3===1&&y<135&&rand()>.998) c=sun;
      for(let l=0;l<5;l++) if(y>ridges[l]) c=l<2?mix(haze,hill,.42+l*.32):mix(hill,ground,(l-2)/2);
      const noise=(rand()-.5)*9;
      const off=4*(y*w+x);
      for(let k=0;k<3;k++) png.data[off+k]=Math.max(0,Math.min(255,c[k]+noise));
      png.data[off+3]=255;
    }
  }
  return PNG.sync.write(png);
}

async function buildFixtures() {
  const roots=['镜头素材','音乐与音效'].map(name=>({name,path:path.join(fixtures,name),enabled:true}));
  const jobs=[
    [0,'场景参考/远景/01 云海日出.png'], [1,'配乐/02 清晨序曲.wav'],
    [0,'动态分镜/03 月夜推进.mp4'], [0,'场景参考/远景/04 松林薄雾.png'],
    [0,'场景参考/黄昏/05 霞光山脊.png'], [0,'动态分镜/06 山间横移.mp4'],
    [1,'环境声/07 风铃节拍.mp3'], [0,'场景参考/远景/08 雪峰蓝调.png'],
    [0,'场景参考/黄昏/09 暮色峡谷.png'], [0,'场景参考/远景/10 黛青河谷.png'],
    [0,'场景参考/黄昏/11 落日余晖.png'], [0,'场景参考/远景/12 星夜群山.png'],
  ];
  await fs.mkdir(cacheDir,{recursive:true});
  const authorized = new Set();
  const encode=(...args)=>execFileSync(ffmpegPath,[
    '-hide_banner','-nostdin','-loglevel','error','-y','-threads','2',...args,
  ], {windowsHide:true,timeout:25000,stdio:['ignore','ignore','pipe']});
  for(const [i,[index,relative]] of jobs.entries()) {
    const file=path.resolve(roots[index].path,relative);
    await fs.mkdir(path.dirname(file),{recursive:true});
    authorized.add(file);
    const ext=path.extname(file);
    const current=await fs.lstat(file).catch(()=>null);
    if (current) assert.ok(current.isFile()&&!current.isSymbolicLink(),'测试文件不应是目录或链接');
    if (!current?.size) {
      if (ext==='.png') await fs.writeFile(file,landscape([0,0,0,2,3,0,0,4,5,8,9,7][i]));
      else if (ext==='.mp4') {
        const png=path.join(fixtures,'video-'+i+'.png');
        await fs.writeFile(png,landscape(i===2?1:6));
        encode('-i',png,'-vf',"zoompan=z='min(zoom+0.001,1.25)':d=180:s=640x360:fps=24",
          '-an','-pix_fmt','yuv420p','-c:v','libx264','-preset','veryfast','-movflags','+faststart',file);
      } else {
        encode('-f','lavfi','-i','sine=frequency='+(i===1?330:495)+':duration=9',
          '-af','volume=0.15,afade=t=in:d=0.6,afade=t=out:st=8:d=1',file);
      }
    }
    const time=1700000000-i;
    await fs.utimes(file,time,time);
  }
  const data=await createLibrary().scan(roots);
  assert.deepEqual(data.errors,[]);
  assert.deepEqual(new Set(data.items.map(item=>item.path)),authorized,'只允许读取自动生成的测试文件');
  const actual=await fs.realpath(fixtures);
  for (const file of authorized) assert.ok((await fs.realpath(file)).startsWith(actual+path.sep));
  return {roots,data,authorized};
}

// Injected in an isolated temporary browser context. Capture only user intent
// at the IPC boundary and mirror the main process's state/index notifications.
function setupMock({ initial, data, roots }) {
  const copy = obj => structuredClone(obj);
  const state = initial, subs = {}, calls = [];
  const emit = (ev,obj) => { for (const cb of subs[ev]||[]) cb(copy(obj)); };
  const commit = () => emit('onState',state);
  const scan = () => {
    const enabled = new Set(state.roots.filter(r=>r.enabled!==false).map(r=>r.path));
    const available = it=>enabled.has(it.root);
    return copy({items:data.items.filter(available),folders:data.folders.filter(available),errors:[]});
  };
  const noop = async () => {};
  const emptyImport = async () => ({imported:[],errors:[]});
  const desktop = {
    state:async () => copy(state), scan:async () => scan(),
    pref:async (k,v) => {state.prefs[k]=v;commit();},
    record:async (action,p) => {
      calls.push({kind:'record',action,p});
      if(action==='fav') state.stars=state.stars.includes(p)?state.stars.filter(i=>i!==p):[p,...state.stars];
      if(action==='clear-stars') state.stars=[];
      if(action==='clear-recent') state.recent=[];
      if(action==='recent') state.recent=[p,...state.recent.filter(i=>i!==p)];
      commit();return copy(state);
    },
    command:async action => {
      calls.push({kind:'command',action});
      if (action==='pin') return (state.pinned=!state.pinned);
      if (['check','download','install'].includes(action)) return copy(state.update);
    },
    file:async (action,p) => {
      const file=scan().items.find(i=>i.path===p);
      if (!file) throw Error('未知测试文件');
      calls.push({kind:'file',action,p});
      if (['open','played','copy'].includes(action)&&state.recent[0]!==p) {
        state.recent=[p,...state.recent.filter(item=>item!==p)];commit();
      }
      if (action==='copy') {
        const image=!['audio','video'].includes(file.type);
        return {path:p,image,format:image?'files+png+dib':'files'};
      }
      if(action==='path') return p;
    },
    link:noop, folder:noop,
    drag:p=>calls.push({kind:'drag',p}),
    drop:async()=>({added:[],pending:[]}),
    pickRoots:async()=>{
      calls.push({kind:'pickRoots'});
      return copy(roots.filter(root=>!state.roots.some(r=>r.path===root.path)));
    },
    setRoots:async next=>{
      if(next.some(r=>!roots.some(allow=>allow.path===r.path))) throw Error('未知测试目录');
      calls.push({kind:'setRoots',next:copy(next)});
      state.roots=copy(next);commit();const db=scan();emit('onIndex',db);return db;
    },
    import:emptyImport,paste:emptyImport,rename:noop,trash:async()=>false,
  };
  for(const event of ['onState','onIndex','onChange','onUpdate','onNotice']) {
    subs[event]=new Set();
    desktop[event]=callback=>{
      subs[event].add(callback);
      return ()=>subs[event].delete(callback);
    };
  }
  Object.defineProperty(window,'__previewCalls',{value:calls});
  Object.defineProperty(window,'api',{value:Object.freeze(desktop)});
}

async function makeRoute({authorized,media},errors,seen) {
  const root=await fs.realpath(ui);
  return async route=>{
    const request=route.request(), url=new URL(request.url());
    const deny=reason=>{errors.push(reason);return route.abort('blockedbyclient');};
    if (!['GET','HEAD'].includes(request.method())) return deny('非只读请求');
    if (url.origin!==origin) return deny('已拦截外部请求 '+url.origin);
    if (url.pathname==='/favicon.ico') return route.fulfill({status:204});
    try {
      if (url.pathname==='/media') {
        const file=url.searchParams.get('path'),mode=url.searchParams.get('mode')||'original';
        if(!authorized.has(file))return deny('未授权的测试路径 '+file);
        seen.add(file);
        const response=await media.handle(file,mode,{method:request.method(),headers:new Headers(request.headers())});
        if(!response.ok) errors.push('无法读取 '+path.basename(file)+' '+mode+' '+response.status);
        return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),
          body:Buffer.from(await response.arrayBuffer())});
      }
      const local=await fs.realpath(path.resolve(ui,'.'+decodeURIComponent(url.pathname)));
      const ext=path.extname(local).toLowerCase();
      if(!local.startsWith(root+path.sep)||!mime[ext]) return deny('未知前端资源 '+url.pathname);
      let body=await fs.readFile(local);
      if(ext==='.js'||ext==='.html') {
        // Adapt only Chrome's in-memory response. Production uses Electron's
        // privileged custom protocol and the unmodified CSP on disk.
        body=body.toString('utf8').replaceAll('asset://local/media',origin+'/media');
        if(ext==='.html') body=body.replace(/\basset:(?=[\s;"'])/g,origin);
      }
      return route.fulfill({status:200,contentType:mime[ext],body});
    } catch(e) { return deny(url.pathname+' '+e.message); }
  };
}

async function screenshot(page,name) {
  // Width of a lazy image may be zero until the first decode. Use the card's
  // bounds, and wait for the current DOM rather than a retired render batch.
  await page.waitForFunction(()=>[...document.querySelectorAll('.card:not([data-type=audio])')].every(card=>{
    const r=card.getBoundingClientRect(), img=card.querySelector('img');
    return r.top>=innerHeight || r.bottom<=0 || (img&&img.complete&&img.naturalWidth>0);
  }),undefined,{timeout:18000});
  await page.evaluate(async()=>{
    await document.fonts.ready;
    await Promise.all([...document.images].filter(img=>{
      const r=img.getBoundingClientRect();
      return r.top<innerHeight&&r.bottom>0&&r.width>0&&img.src;
    }).map(img=>img.decode().catch(()=>{})));
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  await page.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});
}

async function preview(browser,fixtures,[name,width,height,nav,theme]) {
  const {roots,data}=fixtures;
  const empty=name==='empty';
  const initial={roots:empty?[]:roots,stars:[],recent:[],prefs:empty?{}:{nav,theme,size:3,sort:'name-asc'},links:[],
    formats,version,repo,globalKey:true,update:{status:'idle',message:'',version:'',percent:0,repo}};
  const errors=[],seen=new Set();
  const ctx=await browser.newContext({viewport:{width,height},deviceScaleFactor:1,
    locale:'zh-CN',colorScheme:theme,serviceWorkers:'block',acceptDownloads:false});
  const page=await ctx.newPage();
  page.setDefaultTimeout(6000);
  try {
    await ctx.route('**/*',await makeRoute(fixtures,errors,seen));
    await ctx.addInitScript(setupMock,{initial,data,roots});
    page.on('pageerror',e=>errors.push(e.stack||String(e)));
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
    await page.goto(origin+'/index.html',{waitUntil:'load',timeout:15000});
    // Electron's Windows overlay lives outside the renderer. Draw its footprint
    // in screenshots and independently check that it doesn't obscure controls.
    await page.evaluate(()=>{
      const caption=document.createElement('div');
      caption.id='preview-windows-caption';
      caption.style.cssText='position:fixed;top:0;right:0;height:50px;width:138px;pointer-events:none;display:flex;align-items:center;justify-content:space-around;color:var(--text)';
      caption.innerHTML='<svg viewBox="0 0 138 50" width="138" height="50" fill="none" stroke="currentColor" stroke-width="1"><path d="M18 25.5h10M64 20.5h10v10H64zM110 20l10 10m-10 0 10-10"/></svg>';
      document.body.appendChild(caption);
    });
    if(empty) await page.locator('#empty:visible').waitFor();
    else await page.locator('.card[data-id]').first().waitFor();
    if(name==='top') await nestedNavigation(page);
    await screenshot(page,name);
    const info=await page.evaluate(()=>({
      title:document.title,size:[innerWidth,innerHeight],
      overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),
      cards:document.querySelectorAll('.card[data-id]').length,
      decoded:[...document.images].filter(i=>i.src.includes('/media?')&&i.naturalWidth>0).length,
      broken:[...document.images].filter(i=>i.src&&i.complete&&!i.naturalWidth&&i.getBoundingClientRect().width>0).length,
      overlaps:[...document.querySelectorAll('header button,header input,header select')].filter(b=>{
        const r=b.getBoundingClientRect();return r.width>0&&r.right>innerWidth-138&&r.top<50;
      }).map(b=>b.title||b.id||b.innerText),
      text:document.body.innerText.trim().slice(0,145),
    }));
    console.log(name,JSON.stringify({...info,requested:seen.size,errors}));
    assert.equal(info.title,'仙尊管理器');
    assert.equal(info.overflow,0,name+' 内容超出窗口');
    assert.equal(info.broken,0,name+' 存在失效图片');
    assert.deepEqual(info.overlaps,[],name+' 有操作控件与右上角窗口按钮重叠');
    assert.doesNotMatch(await page.locator('body').innerText(),/Animate|\.fla\b|示例素材|案例卡片|生成预览图|AN素材导入/i);
    const side=await page.locator('#side').boundingBox(),main=await page.locator('main').boundingBox();
    assert.ok(side&&main,'缺少导航或素材列表');
    if(nav==='left') assert.ok(side.x+side.width<=main.x+1,'目录树未位于素材列表左侧');
    if(nav==='right') assert.ok(main.x+main.width<=side.x+1,'目录树未位于素材列表右侧');
    if(nav==='top') assert.ok(side.y+side.height<=main.y+1,'目录未位于素材列表上方');
    assert.equal(await page.locator('html').evaluate(el=>el.classList.contains('dark')),theme==='dark','外观偏好未生效');
    if(empty) {
      assert.equal(info.cards,0,'首次启动不应显示示例卡片');
      assert.equal(seen.size,0,'首次启动不应请求任何素材');
      await addLibraries(page,data);
    } else {
      assert.ok(seen.size>0&&info.decoded>0,name+' 未加载素材图');
      if(name==='light') await interaction(page,data);
    }
    assert.deepEqual(errors,[],name+' 渲染有错误');
  } catch (e) {
    await page.screenshot({path:path.join(output,'failure-'+name+'.png')}).catch(()=>{});
    console.error(name,e.stack,errors);
    throw e;
  } finally {await ctx.close();}
}

const cards='.card[data-id]';
async function addLibraries(page,data) {
  await page.locator('#empty [data-op=add],.sideTop [data-op=add]').last().click();
  const dialog=page.locator('#dialog[open]');
  if (await dialog.count()) {
    if (!(await page.evaluate(()=>window.__previewCalls.some(c=>c.kind==='pickRoots'))))
      await dialog.locator('[data-op=pick]').click();
    await dialog.locator('[data-op=save-roots]').click();
  }
  await page.waitForFunction(async()=> (await window.api.state()).roots.length===2);
  await page.locator(cards).first().waitFor();
  const calls=await page.evaluate(()=>window.__previewCalls);
  assert.ok(calls.find(c=>c.kind==='setRoots'&&c.next.length===2),'空库添加未保存');
  assert.ok((await page.locator(cards).count())<=data.items.length);
}

async function nestedNavigation(page) {
  const folder=name=>page.locator('#quick,#folders').getByText(name,{exact:true}).first();
  await folder('镜头素材').click();
  await folder('场景参考').click();
  await folder('远景').click();
  await page.locator('.card[data-id]').filter({hasText:'云海日出'}).waitFor();
  assert.equal(await page.locator('.card[data-id]').filter({hasText:'霞光山脊'}).count(),0);
  const ys=await Promise.all(['镜头素材','场景参考','远景'].map(async name=>Math.round((await folder(name).boundingBox()).y)));
  assert.ok(ys[0]<ys[1]&&ys[1]<ys[2],'顶部应分层显示目录 '+ys);
}
async function interaction(page,data) {
  const grid=page.locator(cards);
  const names=['云海日出','清晨序曲','月夜推进'];
  const tile=name=>grid.filter({hasText:name}).first();
  const calls=()=>page.evaluate(()=>window.__previewCalls.slice());
  const copyCalls=async()=> (await calls()).filter(c=>c.kind==='file'&&c.action==='copy');
  const state=()=>page.evaluate(()=>window.api.state());
  const fileFor=name=>data.items.find(row=>row.name.includes(name)).path;
  assert.equal(await page.locator('[data-op=import]').first().innerText(),'素材导入');
  assert.equal(await grid.count(),data.items.length,'卡片数量与索引不一致');
  for(const name of names) {
    const card=tile(name);
    const before=(await copyCalls()).length;
    if (name===names[1]) await card.locator('.tileInfo .truncate').click();
    else await card.locator('.cover').click({position:{x:26,y:56}});
    await page.waitForFunction(n=>window.__previewCalls.filter(c=>c.kind==='file'&&c.action==='copy').length>n,before);
    const contents=await copyCalls();
    assert.equal(contents.length,before+1,'单击应仅复制一次');
    assert.equal(contents.at(-1).p,fileFor(name),'必须复制原始素材');
    assert.equal(await page.locator('dialog[open]').count(),0,'单击复制不应打开播放器');
    const dragTarget=await card.evaluateHandle(el=>el.matches('[draggable=true]')?el:el.querySelector('[draggable=true]'));
    assert.ok(dragTarget.asElement(),'卡片缺少可拖出区域');
    await dragTarget.asElement().dispatchEvent('dragstart');
    assert.equal((await calls()).findLast(c=>c.kind==='drag')?.p,fileFor(name),'拖出的不是当前文件');
  }
  assert.deepEqual((await state()).recent,names.map(fileFor).reverse(),'最近使用中的原文件顺序错误');
  const before=(await copyCalls()).length;
  const audio=tile(names[1]).locator('audio');
  await audio.scrollIntoViewIfNeeded();
  const box=await audio.boundingBox();
  await audio.click({position:{x:23,y:Math.round(box.height/2)}});
  await page.waitForFunction(()=>[...document.querySelectorAll('.card audio')].some(a=>!a.paused&&a.currentTime>.05));
  await screenshot(page,'audio');
  assert.equal((await copyCalls()).length,before,'操作音频控件不应触发复制');
  await audio.evaluate(a=>a.pause());
  await tile(names[2]).locator('.play-video').click();
  const video=page.locator('dialog[open] video').first();
  await video.waitFor();
  await page.waitForFunction(()=>[...document.querySelectorAll('dialog[open] video')].some(v=>v.videoWidth>0&&!v.paused&&v.currentTime>.1));
  assert.equal((await copyCalls()).length,before,'播放视频不应触发复制');
  await screenshot(page,'video');
  await page.keyboard.press('Escape');
  await video.waitFor({state:'detached'});
  const first=tile(names[0]);
  await first.hover();
  await first.locator('[data-op=fav]').click();
  assert.deepEqual((await state()).stars,[fileFor(names[0])]);
  await page.locator('#quick').getByText(/收藏/).first().click();
  assert.equal(await grid.count(),1,'收藏视图未正确筛选');
  await page.locator('#quick').getByText(/全部素材/).first().click();
  await first.hover();
  await first.locator('[data-op=fav]').click();
  assert.deepEqual((await state()).stars,[],'未取消收藏');
  await page.fill('#query','雪峰蓝调');
  await page.waitForFunction(()=>document.querySelectorAll('.card[data-id]').length===1);
  assert.match(await grid.first().innerText(),/雪峰蓝调/);
  await page.fill('#query','');
  await page.waitForFunction(count=>document.querySelectorAll('.card[data-id]').length===count,data.items.length);
  for (const type of ['audio','video','asset','all']) {
    await page.locator('#types [data-kind='+type+']').click();
    assert.equal(await grid.count(),data.items.filter(it=>type==='all'||it.type===type).length,'素材类型筛选错误 '+type);
  }
  await page.locator('.sideTop [data-op=manage]').click();
  const dialog=page.locator('#dialog[open]');
  await dialog.waitFor();
  await screenshot(page,'libraries');
  const checkbox=dialog.locator('input[type=checkbox]').first();
  await checkbox.uncheck();
  await dialog.locator('[data-op=save-roots]').click();
  await page.waitForFunction(async()=> (await window.api.state()).roots.filter(r=>r.enabled).length===1);
  await page.locator('#quick').getByText(/全部素材/).first().click();
  assert.equal(await grid.count(),data.items.filter(it=>it.type==='audio').length,'停用素材库未更新卡片');
  await page.locator('.sideTop [data-op=manage]').click();
  await checkbox.check();
  await dialog.locator('[data-op=save-roots]').click();
  await page.waitForFunction(async()=> (await window.api.state()).roots.filter(r=>r.enabled).length===2);
  await page.locator('#quick').getByText(/全部素材/).first().click();
  assert.equal(await grid.count(),data.items.length,'重新启用素材库未恢复卡片');
  await page.locator('[data-op=import]').first().click();
  assert.match(await dialog.innerText(),/素材导入/);
  await page.keyboard.press('Escape');
  await page.locator('#updates').click();
  assert.match(await dialog.innerText(),/更新/);
  await page.keyboard.press('Escape');
  console.log('界面交互通过：单击复制、拖出原件、卡片试听、视频播放、收藏、搜索、素材库启停、素材导入与更新入口');
}

async function run() {
  await fs.access(path.join(ui,'index.html'));
  const fixtures=await buildFixtures();
  fixtures.media=createMedia({cacheDir,ffmpegPath});
  if(process.argv.includes('--fixtures-only')) {
    try {
      for(const file of fixtures.data.items) {
        const mode=file.type==='audio'?'original':'thumb';
        const response=await fixtures.media.handle(file.path,mode,{method:'GET'});
        assert.equal(response.status,200,file.name+' 无法加载');
        assert.ok((await response.arrayBuffer()).byteLength>0,file.name+' 没有媒体内容');
      }
      console.log('离线素材和缩略图已就绪 '+fixtures.data.items.length+' 项');
    } finally {fixtures.media.dispose();}
    return;
  }
  const browser=await chromium.launch({headless:true,executablePath,
    args:['--disable-background-networking','--disable-component-update','--no-first-run','--mute-audio']});
  const failures=[];
  try {
    for(const view of views) {
      if(process.argv.length>2&&!process.argv.slice(2).includes(view[0]))continue;
      try { await preview(browser,fixtures,view); }
      catch(e) { failures.push(view[0]+': '+e.message); }
    }
  } finally {fixtures.media.dispose();await browser.close();}
  assert.deepEqual(failures,[]);
  console.log('离线界面检查通过。截图目录 '+output);
}

run().catch(error=>{console.error(error);process.exitCode=1;});

