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
const developer = require('../src/developer.json');
const { version } = require('../package.json');
const { chromium } = require(process.env.PREVIEW_PLAYWRIGHT ||
  'playwright');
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
  ['empty',1400,900,'left','light'], ['light',1440,900,'left','light'],
  ['dark',1440,900,'left','dark'], ['compact',900,570,'left','light'],
  ['top',1440,900,'top','light'], ['right',1440,900,'right','light'],
  ['mac',1280,800,'left','light'], ['mac-compact',900,570,'left','dark'],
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
  const roots=['镜头素材','音乐与音效'].map(name=>({name,path:path.join(fixtures,name),enabled:true,managed:true}));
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
        encode('-f','lavfi','-i','anullsrc=r=44100:cl=mono','-t','9',file);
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
  state.playback={rate:1,chosen:false,overrides:[]};
  const emit = (ev,obj) => { for (const cb of subs[ev]||[]) cb(copy(obj)); };
  const commit = () => emit('onState',state);
  const scan = () => {
    const enabled = new Set(state.roots.filter(r=>r.enabled!==false).map(r=>r.path));
    const available = it=>enabled.has(it.root);
    return copy({items:data.items.filter(available),folders:data.folders.filter(available),errors:[]});
  };
  const noop = async () => {};
  const chosenBase='E:\\创作素材\\音乐';
  let batch=0;
  const tokens=new Set();
  // Build in-memory metadata only. Synthetic chat images reuse a generated
  // image fixture for their preview, never a path supplied by the page.
  async function importMock(dest,list,mode='files'){
    const target=scan().folders.find(f=>f.path===dest);
    if(!target||!state.roots.some(r=>r.managed&&r.enabled&&r.path===target.root))throw Error('未知导入位置');
    if(mode==='drop'&&(!list?.length||!tokens.delete(list[0])))throw Error('拖入内容不可用');
    calls.push({kind:'import',dest,mode,list:copy(list)});
    const root=target.root,dir=mode==='folder'?dest+'\\外景\\分镜':dest;
    if(mode==='folder'){
      data.folders.push({root,path:dest+'\\外景',parent:dest,name:'外景'},{root,path:dir,parent:dest+'\\外景',name:'分镜'});
    }
    const image=data.items.find(r=>r.type==='asset');
    const name=mode==='drop'?'聊天图片 '+batch+'.png':mode==='folder'?'镜头记录.txt':'剪辑清单.pdf';
    const path=dir+'\\'+name,ext=name.split('.').pop();
    const entry={root,dir,path,name,ext,size:1024,mtime:1710000000,ctime:1710000000};
    data.items.push(mode==='drop'?{...image,...entry,preview:image.path}:{...entry,type:'file',preview:''});
    emit('onImportProgress',{files:1,folders:mode==='folder'?2:0,bytes:entry.size,current:name});
    emit('onIndex',scan());
    return {imported:[path],errors:[],folders:mode==='folder'?2:0,topFolders:mode==='folder'?[dest+'\\外景']:[],skipped:0};
  }
  const desktop = {
    state:async () => copy(state), scan:async () => scan(),
    playback:async (rate,file)=>{
      calls.push({kind:'playback',rate,file});
      if(file===undefined)Object.assign(state.playback,{rate,chosen:true});
      else{
        const map=new Map(state.playback.overrides);
        if(rate===null)map.delete(file);else map.set(file,rate);
        state.playback.overrides=[...map];
      }
      emit('onPlayback',{rate,file});
    },
    pref:async (k,v) => {
      if(k==='startAtLogin'){state.loginStatus={supported:true,enabled:v};commit();return copy(state.loginStatus)}
      if(k==='quickKey'&&v==='Alt+X')throw Error('快捷键已被占用或系统不支持，请更换组合');
      if(k==='quickKey')state.globalKey=!!v;
      state.prefs[k]=v;
      if(k==='closeBehavior'&&v==='tray')state.prefs.showTray=true;
      if(k==='showTray'&&!v&&state.prefs.closeBehavior==='tray')state.prefs.closeBehavior='minimize';
      commit();
    },
    record:async (action,p) => {
      calls.push({kind:'record',action,p});
      if(action==='fav') state.stars=state.stars.includes(p)?state.stars.filter(i=>i!==p):[p,...state.stars];
      if(action==='clear-stars') state.stars=[];
      if(action==='clear-recent') state.recent=[];
      if(action==='recent') state.recent=[p,...state.recent.filter(i=>i!==p)];
      commit();return copy(state);
    },
    command:async (action,value) => {
      calls.push({kind:'command',action});
      if(action==='discard-drop'){for(const token of value)tokens.delete(token);return true}
      if(action==='copy-wechat')return true;
      if(action==='claim-update')return !!state.prefs.updateReminder;
      if(action==='skip'){state.update={status:'idle',version:state.version};emit('onUpdate',state.update);return true}
      if(action==='later')return true;
      if(action==='login-status')return copy(state.loginStatus);
      if (action==='pin') return (state.pinned=!state.pinned);
      if (['check','download','install'].includes(action)) return copy(state.update);
    },
    file:async (action,p) => {
      if(action==='copy-many'){
        const known=new Set(scan().items.map(it=>it.path));
        if(!p.length||p.some(file=>!known.has(file)))throw Error('未知测试文件');
        calls.push({kind:'file',action,p:copy(p)});
        state.recent=[...p,...state.recent.filter(x=>!p.includes(x))];commit();
        return {count:p.length,format:'files'};
      }
      const file=scan().items.find(i=>i.path===p);
      if (!file) throw Error('未知测试文件');
      calls.push({kind:'file',action,p});
      if (['open','played','copy'].includes(action)&&state.recent[0]!==p) {
        state.recent=[p,...state.recent.filter(item=>item!==p)];commit();
      }
      if (action==='copy') {
        const image=file.type==='asset';
        return {path:p,image,format:image?'files+png+dib':'files'};
      }
      if(action==='path') return p;
    },
    link:async (action,link)=>{
      if(action==='add')state.links.push(copy(link));
      if(action==='remove')state.links=state.links.filter(l=>l.url!==link);
      commit();
    }, folder:noop,
    drag:p=>{calls.push({kind:'drag',p});queueMicrotask(()=>emit('onExportEnd',null))},
    drop:async(files)=>{
      const token='fixture-'+(++batch);
      tokens.add(token);calls.push({kind:'drop',files:files.length});
      return {pending:[token],errors:[],count:1};
    },
    chooseLibraryBase:async()=>{calls.push({kind:'chooseLibraryBase'});return window.__nextChoice??chosenBase},
    ensureLibrary:async()=>state.roots.find(r=>r.enabled&&r.managed)||desktop.createLibrary('我的素材库',state.libraryBase),
    createSubLibrary:async(parent,name)=>{
      const root=data.folders.find(f=>f.path===parent)?.root;
      if(!root)throw Error('缺少上级目录');
      const folder={parent,root,path:parent+'\\'+name,name};
      if(data.folders.some(f=>f.path===folder.path))throw Error('已存在同名文件夹');
      data.folders.push(folder);emit('onIndex',scan());return copy(folder);
    },
    renameLibrary:async(oldPath,name)=>{
      const folder=data.folders.find(f=>f.path===oldPath);
      const path=oldPath.slice(0,oldPath.lastIndexOf('\\')+1)+name;
      const change={oldPath,path,name,parent:folder.parent};
      const move=p=>p===oldPath||p?.startsWith(oldPath+'\\')?path+p.slice(oldPath.length):p;
      for(const f of [...data.folders,...data.items,...roots,...state.roots]){
        if(f.path===oldPath)f.name=name;
        for(const key of ['root','path','dir','parent'])if(f[key])f[key]=move(f[key]);
      }
      commit();emit('onLibraryChange',change);emit('onIndex',scan());return change;
    },
    createLibrary:async(name,base)=>{
      const attached=base!==state.libraryBase;
      if(window.__libraryError)throw Error(window.__libraryError);
      if(![state.libraryBase,chosenBase].includes(base)||(!attached&&!name)||/[\\/:]/.test(name))throw Error('未知新建位置');
      const path=attached?base:base+'\\'+name;
      name||=path.split('\\').at(-1);
      if(roots.some(r=>r.path===path))throw Error('该素材库已存在');
      const root={path,name,enabled:true,managed:true,...(attached?{attached:true}:{})};
      calls.push({kind:'createLibrary',name,base});
      roots.push(copy(root));state.roots.push(root);commit();
      data.folders.push({path,root:path,name,parent:''});
      emit('onIndex',scan());
      return copy(root);
    },
    setRoots:async (next,options)=>{
      if(next.some(r=>!roots.some(allow=>allow.path===r.path))) throw Error('未知测试目录');
      calls.push({kind:'setRoots',next:copy(next)});
      state.roots=copy(next);commit();const db=scan();emit('onIndex',db);return options?.background?{background:true}:db;
    },
    import:importMock,paste:dest=>importMock(dest,undefined,'paste'),cancelImport:noop,rename:noop,
    trash:async file=>{calls.push({kind:'trash',file});return false},
  };
  for(const event of ['onState','onIndex','onScan','onLibraryChange','onImportProgress','onUpdate','onNotice','onPlayback','onExportEnd']) {
    subs[event]=new Set();
    desktop[event]=callback=>{
      subs[event].add(callback);
      return ()=>subs[event].delete(callback);
    };
  }
  Object.defineProperty(window,'__previewCalls',{value:calls});
  Object.defineProperty(window,'__previewIndex',{value:db=>emit('onIndex',db)});
  Object.defineProperty(window,'__previewLegacy',{value:(legacy,viewOnly=false)=>{
    state.roots[0].managed=!legacy;
    if(viewOnly)state.roots[0].showAllFiles=true;else delete state.roots[0].showAllFiles;
    commit();emit('onIndex',scan());
  }});
  Object.defineProperty(window,'__previewRecords',{value:(stars,recent)=>{
    state.stars=stars;state.recent=recent;commit();
  }});
  Object.defineProperty(window,'__previewUpdate',{value:value=>{
    state.update=copy(value);emit('onUpdate',value);
  }});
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
  await page.waitForFunction(()=>[...document.querySelectorAll('.card[data-type=asset],.card[data-type=video]')].every(card=>{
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
  // A first Chromium capture can wait for GPU startup on a busy Windows host.
  await page.screenshot({path:path.join(output,name+'.png'),animations:'disabled',timeout:30000});
}

async function preview(browser,fixtures,[name,width,height,nav,theme]) {
  const {roots,data}=fixtures;
  const empty=name==='empty',mac=name.startsWith('mac');
  const initial={roots:empty?[]:roots,stars:[],recent:[],prefs:empty?{}:{nav,theme,size:3,sort:'name-asc',updateReminder:true,autoUpdate:false,showLauncher:true,quickKey:'Control+Alt+Z',rememberWindow:true,closeBehavior:'tray',showTray:true},links:[],
    platform:mac?'darwin':'win32',libraryBase:mac?'/Users/demo/Pictures/至极管理器/素材库':'D:\\软件\\至极管理器\\素材库',loginStatus:{enabled:false,supported:true},
    formats,version,repo,developer,globalKey:true,defaultQuickKey:'Control+Alt+Z',update:{status:'idle',message:'',version:'',percent:0,repo}};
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
    if(!mac)await page.evaluate(()=>{
      const caption=document.createElement('div');
      caption.id='preview-windows-caption';
      caption.style.cssText='position:fixed;top:0;right:0;height:50px;width:138px;pointer-events:none;display:flex;align-items:center;justify-content:space-around;color:var(--text)';
      caption.innerHTML='<svg viewBox="0 0 138 50" width="138" height="50" fill="none" stroke="currentColor" stroke-width="1"><path d="M18 25.5h10M64 20.5h10v10H64zM110 20l10 10m-10 0 10-10"/></svg>';
      document.body.appendChild(caption);
    });
    // Only the offline preview needs placeholders for the native macOS buttons.
    if(mac)await page.evaluate(()=>{
      const lights=document.createElement('div');
      lights.id='preview-mac-caption';
      lights.style.cssText='position:fixed;top:18px;left:16px;display:flex;gap:8px;pointer-events:none';
      for(const color of ['#ff5f57','#febc2e','#28c840']){
        const dot=document.createElement('span');
        dot.style.cssText='width:14px;height:14px;border-radius:50%;background:'+color+';box-shadow:inset 0 0 0 1px #0001';
        lights.append(dot);
      }
      document.body.append(lights);
    });
    if(empty) await page.locator('#empty:visible').waitFor();
    else await page.locator('.card[data-id]').first().waitFor();
    if(nav==='top')await nestedNavigation(page,data);
    else await quickNavigation(page,false);
    await screenshot(page,name);
    const info=await page.evaluate(()=>({
      title:document.title,size:[innerWidth,innerHeight],
      overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),
      cards:document.querySelectorAll('.card[data-id]').length,
      decoded:[...document.images].filter(i=>i.src.includes('/media?')&&i.naturalWidth>0).length,
      broken:[...document.images].filter(i=>i.src&&i.complete&&!i.naturalWidth&&i.getBoundingClientRect().width>0).length,
      overlaps:[...document.querySelectorAll('header button,header input,header select')].filter(b=>{
        const r=b.getBoundingClientRect(),mac=document.documentElement.classList.contains('mac');
        return r.width>0&&r.top<50&&(mac?r.left<86:r.right>innerWidth-138);
      }).map(b=>b.title||b.id||b.innerText),
      text:document.body.innerText.trim().slice(0,145),
    }));
    console.log(name,JSON.stringify({...info,requested:seen.size,errors}));
    assert.equal(info.title,'至极管理器');
    assert.equal((await page.locator('#titlebar .brand').innerText()).trim(),'至极管理器');
    assert.equal(await page.locator('#foldWindow,[data-op=fold-window]').count(),0,'标题栏不再提供独立的悬浮条');
    assert.equal(info.overflow,0,name+' 内容超出窗口');
    assert.equal(info.broken,0,name+' 存在失效图片');
    assert.deepEqual(info.overlaps,[],name+' 有操作控件与系统窗口按钮重叠');
    const brand=await page.locator('#titlebar .brand img').boundingBox();
    assert.equal(brand.x,mac?90:width<=1100?13:17,'品牌图标偏离系统标题栏原位置');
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
      await addLibraries(page);
      await bulkRemoval(page);
    } else {
      assert.ok(seen.size>0&&info.decoded>0,name+' 未加载素材图');
      if(nav!=='top')await folderExpansion(page,data,name);
      if(name==='light') await interaction(page,data);
      if(name!=='top')await speedInteraction(page,name);
      if(['light','compact','dark'].includes(name)) await batchInteraction(page,data,name);
      if(mac){
        assert.ok(await page.locator('html.mac').count());
        await page.keyboard.press('Meta+f');
        assert.ok(await page.locator('#query').evaluate(el=>document.activeElement===el));
        await page.locator('#query').blur();
        await page.locator('#startBatch').click();
        await page.keyboard.press('Meta+a');
        assert.equal(await page.locator('.tile.picked').count(),data.items.length);
        await page.keyboard.press('Meta+c');
        await page.waitForFunction(n=>window.__previewCalls.some(c=>c.action==='copy-many'&&c.p.length===n),data.items.length);
        await page.keyboard.press('Escape');
      }
      if(mac||['light','compact','dark'].includes(name))await preferencesInteraction(page,name);
      if(name==='dark') await largeLibrary(page);
      if(['light','compact','mac-compact','top','right'].includes(name)) await navigationMemory(page,name);
    }
    assert.deepEqual(errors,[],name+' 渲染有错误');
  } catch (e) {
    await page.screenshot({path:path.join(output,'failure-'+name+'.png')}).catch(()=>{});
    console.error(name,e.stack,errors);
    throw e;
  } finally {await ctx.close();}
}

const quickPages={'我的收藏':'fav','最近使用':'recent','全部素材':'all'};
async function quickNavigation(page,top){
  for(const [label,id] of Object.entries(quickPages)){
    const button=page.locator('#quick [data-route='+id+']');
    const count=await button.locator('small').textContent();
    assert.match(count,/^\d+$/);
    assert.equal(await button.locator('.label').textContent(),label);
    assert.equal(await button.locator('.label').isVisible(),!top,label+' 文字显示位置错误');
    assert.equal(await button.locator('small').isVisible(),!top,label+' 计数显示位置错误');
    assert.ok(await button.locator('svg').isVisible(),label+' 图标不可见');
    assert.equal(await button.getAttribute('title'),top?label+' · '+count:label);
    if(!top)continue;
    assert.equal(await button.getAttribute('aria-label'),label);
    const box=await button.boundingBox();
    assert.ok(box.width>=26&&box.width<=34&&box.height>=26,label+' 应保持紧凑且可点击');
    await page.locator('#quick').getByRole('button',{name:label,exact:true}).click();
    assert.equal(await page.locator('#quick [aria-current=page]').getAttribute('data-route'),id);
    assert.equal(await page.locator('#name').innerText(),label);
  }
}

async function folderExpansion(page,data,name){
  const nodes=page.locator('#folders [data-route]');
  const root=page.locator('#folders [data-route]').filter({hasText:'镜头素材'});
  const music=page.locator('#folders [data-route]').filter({hasText:'音乐与音效'});
  assert.equal(await nodes.count(),2,'启动仅显示总文件夹');
  assert.equal(await root.getAttribute('aria-expanded'),'false');
  await root.locator('.label').click();
  assert.equal(await page.locator('#grid .tile').count(),0,'仅含子库的根不显示后代素材');
  assert.equal(await nodes.count(),2,'选中总目录不应自动展开');
  await root.locator('.arrow').click();
  assert.equal(await nodes.count(),4);
  const leaf=nodes.filter({hasText:'动态分镜'}),branch=nodes.filter({hasText:'场景参考'});
  assert.equal(await leaf.locator('.arrow').count(),0,'没有子库时不能预留展开按钮');
  const iconInset=row=>row.evaluate(el=>el.querySelector(':scope > svg').getBoundingClientRect().left-el.getBoundingClientRect().left-parseFloat(getComputedStyle(el).paddingLeft));
  const step=await iconInset(branch);
  assert.ok(Math.abs(await iconInset(leaf))<1&&step>=20&&step<=25,'左、右侧栏仅在有子库时为展开按钮让位');
  if(['light','right'].includes(name)){
    await branch.locator('.arrow').click();
    await nodes.filter({hasText:'远景'}).locator('.label').click();
    await screenshot(page,'sidebar-'+name);
    await branch.locator('.arrow').click();
  }
  await music.locator('.label').click();
  assert.equal(await music.getAttribute('aria-expanded'),'false');
  assert.equal(await root.getAttribute('aria-expanded'),'true');
  await page.evaluate(d=>window.__previewIndex(d),data);
  assert.equal(await nodes.count(),4,'刷新保留用户展开的目录');
  await page.fill('#folderQuery','环境声');
  assert.equal(await nodes.count(),1);
  await nodes.first().click();
  await page.fill('#folderQuery','');
  assert.equal(await music.getAttribute('aria-expanded'),'false','搜索不能改变展开记录');
  await music.press('ArrowRight');
  assert.equal(await nodes.count(),6);
  await root.press('ArrowLeft');
  assert.equal(await nodes.count(),4);
  assert.equal(await music.getAttribute('aria-expanded'),'true');
  await page.locator('#fold').click();assert.equal(await nodes.count(),2);
  await page.locator('#fold').click();assert.equal(await nodes.count(),data.folders.length);
  await root.locator('.arrow').click();
  await music.locator('.arrow').click();
  assert.equal(await nodes.count(),2);
  assert.equal(await page.locator('#fold').getAttribute('title'),'展开所有目录','不可见的子目录不应阻止一键展开');
  await page.locator('#fold').click();assert.equal(await nodes.count(),data.folders.length);
  await page.locator('#fold').click();assert.equal(await nodes.count(),2);
  await page.locator('#quick [data-route=all]').click();
  if(name==='light'){
    await root.locator('.arrow').click();assert.equal(await nodes.count(),4);
    const other=await page.context().newPage();
    try{
      await other.goto(origin+'/index.html');await other.locator('.tile').first().waitFor();
      assert.equal(await other.locator('#folders [data-route]').count(),2);
    }finally{await other.close()}
    assert.equal(await nodes.count(),4);
    await root.locator('.arrow').click();
  }
  console.log('PASS collapsed roots, independent manual expansion, refresh, search, keyboard and fold-all',name);
}

async function navigationMemory(page,name){
  // The fixture is a list of names only. No network share is mounted.
  function index(){
    const root='\\\\fixture.invalid\\浏览定位测试',folders=[{path:root,name:'浏览定位测试',root,parent:''}],items=[];
    for(const [name,count] of [['古风',62],['搞笑',32],['长列表',2000],['未浏览',93],['另一个长列表',321]]){
      const dir=root+'\\'+name;
      folders.push({name,path:dir,parent:root,root});
      for(let i=0;i<count;i++){
        const title=name+'-'+String(i).padStart(4,'0')+'.wav';
        items.push({dir,root,path:dir+'\\'+title,name:title,type:'audio',ext:'wav',size:i+1,mtime:i,ctime:i});
      }
    }
    window.__previewIndex({items,folders,errors:[]});
    window.__previewRecords(items.slice(0,100).map(r=>r.path),items.slice(27,200).map(r=>r.path));
    window.fixtureIndex={items,folders,errors:[]};
  }
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  const list=page.locator('#scroller'),top=()=>list.evaluate(s=>s.scrollTop);
  const go=async label=>{
    if(quickPages[label])await page.locator('#quick [data-route='+quickPages[label]+']').click();
    else await page.locator('#quick,#folders').getByText(label,{exact:true}).first().click();
    await settle();
  };
  const scroll=async y=>{
    await list.evaluate((s,y)=>{s.scrollTop=y},y);await settle();
    const n=await top();assert.ok(n>0);return n;
  };
  const at=async y=>{await settle();assert.equal(await top(),y,name+' '+await page.locator('#name').innerText())};
  const kind=type=>page.locator('#types [data-kind='+type+']').click();
  await page.evaluate(index);
  if(name==='top'){
    assert.equal(await page.locator('#quick [data-route=fav]').getAttribute('title'),'我的收藏 · 100');
    assert.equal(await page.locator('#quick [data-route=recent]').getAttribute('title'),'最近使用 · 173');
  }
  await go('全部素材');await kind('all');
  const all=await scroll(7123);
  await go('浏览定位测试');
  if(name!=='top')await page.locator('#folders [aria-expanded=false] .arrow').first().click();
  await go('古风');await at(0);
  const a=await scroll(1327);
  await go('搞笑');await at(0);
  const b=await scroll(455);
  await go('古风');await at(a);
  // A wheel tick already dispatched on the old view must not shift a fresh
  // folder or one that has its own non-zero offset. Cover both grid modes.
  async function switchWithMomentum(label,expected){
    await page.evaluate(label=>{
      const old=document.getElementById('scroller');
      const to=[...document.querySelectorAll('#folders .label')].find(n=>n.textContent===label);
      to.click();
      requestAnimationFrame(()=>old.scrollBy(0,819));
    },label);
    await at(expected);
    assert.equal(await page.locator('#name').innerText(),label);
  }
  await switchWithMomentum('未浏览',0);
  const mid=await scroll(1133);
  await switchWithMomentum('搞笑',b);
  await switchWithMomentum('另一个长列表',0);
  const otherDeep=await scroll(13713);
  await switchWithMomentum('未浏览',mid);
  await switchWithMomentum('另一个长列表',otherDeep);
  await switchWithMomentum('搞笑',b);
  await switchWithMomentum('古风',a);
  await page.locator('[data-op=back]').click();await at(b);
  await page.locator('[data-op=forward]').click();await at(a);
  await go('古风');await at(a);
  await kind('audio');await at(0);
  const audio=await scroll(573);
  await go('搞笑');await at(b);
  await go('古风');await at(audio);
  assert.equal(await page.locator('#types .selected').getAttribute('data-kind'),'audio');
  await kind('all');await at(a);
  const bottom=await scroll(1e7);
  await go('长列表');await at(0);const deep=await scroll(33077);
  await go('古风');await at(bottom);
  await go('长列表');await at(deep);
  await page.locator('#scope').selectOption('here');
  await page.fill('#query','长列表-00');
  await page.waitForFunction(()=>document.querySelector('#total').textContent==='100 项');
  await at(0);
  const result=await scroll(882);
  await page.fill('#query','');await page.waitForFunction(()=>document.querySelector('#name').textContent==='长列表');
  await at(deep);
  await page.fill('#query','长列表-00');
  await page.waitForFunction(()=>document.querySelector('#total').textContent==='100 项');
  await at(result);
  // Click before the debounce expires. Old input must not reset the new page.
  await page.evaluate(()=>{
    const q=document.querySelector('#query');q.value='不会命中';q.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('#quick [data-route=fav]').click();
  });
  await page.waitForTimeout(130);await at(0);
  const fav=await scroll(987);
  await go('最近使用');const recent=await scroll(1789);
  await go('全部素材');await at(all);
  await go('我的收藏');await at(fav);
  await go('最近使用');await at(recent);
  await go('浏览定位测试');await go('长列表');await at(deep);
  if(name==='light'){
    const firstVisible=()=>list.evaluate(s=>{
      const y=s.getBoundingClientRect().top;
      return [...s.querySelectorAll('.tile')].find(t=>t.getBoundingClientRect().bottom>y+1).title;
    });
    const first=await firstVisible();
    await go('搞笑');
    await page.setViewportSize({width:940,height:620});await settle();
    await page.evaluate(()=>{
      const db=window.fixtureIndex,source=db.items.at(-1);
      for(let i=0;i<12;i++)db.items.unshift({...source,name:'000'+i+'.wav',path:source.dir+'\\000'+i+'.wav'});
      window.__previewIndex(db);
    });
    await go('长列表');
    assert.ok(await list.evaluate((s,title)=>{
      const r=s.getBoundingClientRect();
      return [...s.querySelectorAll('.tile')].some(t=>t.title===title&&t.getBoundingClientRect().bottom>r.top&&t.getBoundingClientRect().top<r.bottom);
    },first),'窗口和内容变化后应找回原来的素材');
    const saved=await top();
    const other=await page.context().newPage();
    try{
      await other.goto(origin+'/index.html');await other.locator('.tile').first().waitFor();
      await other.evaluate(index);
      await other.locator('#folders [aria-expanded=false] .arrow').first().click();
      await other.locator('#folders').getByText('长列表',{exact:true}).first().click();
      assert.equal(await other.locator('#scroller').evaluate(s=>s.scrollTop),0,'新窗口不继承旧窗口的位置');
    }finally{await other.close()}
    await at(saved);
    await go('搞笑');await scroll(149);await go('长列表');await at(saved);
    await list.evaluate(s=>s.scrollTop=0);await go('搞笑');await at(149);await go('长列表');await at(0);
  }
  console.log('PASS per-window navigation, pending wheel, folders, filters, history, search and quick pages',name);
}

async function largeLibrary(page){
  // No files are created. A synthetic network library exercises the renderer
  // without permitting any fixture path to leave the isolated browser.
  const stats=await page.evaluate(()=>{
    const root='\\\\fixture.invalid\\测试库',folders=[{path:root,root,name:'测试库',parent:''}];
    for(let i=1;i<=1200;i++){
      const name='分类'+String(i).padStart(4,'0');
      folders.push({path:root+'\\'+name,root,name,parent:root});
    }
    const items=Array.from({length:50000},(_,i)=>{
      const name='曲目'+String(i).padStart(5,'0')+'.wav',dir=folders[i%1200+1].path;
      return {dir,root,name,path:dir+'\\'+name,ext:'wav',type:'audio',size:i+128,mtime:i,ctime:i,preview:'',previewSize:0,previewExt:''};
    });
    const start=performance.now();
    window.__previewIndex({items,folders,errors:[]});
    return {loadMs:Math.round(performance.now()-start),mounted:document.querySelectorAll('.tile').length,
      tree:document.querySelectorAll('#folders .nav').length};
  });
  const tiles=page.locator('#grid .tile'),scroller=page.locator('#scroller');
  assert.ok(stats.mounted>0&&stats.mounted<90&&stats.tree<260,JSON.stringify(stats));
  assert.equal(stats.tree,1,'大素材库也必须默认收起');
  await page.locator('#folders [aria-expanded=false] .arrow').click();
  const firstBatch=await page.locator('#folders .nav').count();
  assert.ok(firstBatch>200&&firstBatch<260);
  await page.locator('#folders [data-op=more-folders]').click();
  assert.ok(await page.locator('#folders .nav').count()>firstBatch);
  await page.locator('#startBatch').click();
  await page.locator('#grid .tile[data-index="0"] .pick').check();
  await scroller.evaluate(s=>{s.scrollTop=s.scrollHeight});
  const final=page.locator('#grid .tile[data-index="49999"]');
  await final.waitFor();
  assert.ok(await tiles.count()<90);
  await final.locator('.pick').check();
  assert.equal(await page.locator('#batchCount').innerText(),'已选 2 项');
  await page.setViewportSize({width:930,height:625});
  await scroller.evaluate(s=>{s.scrollTop=s.scrollHeight});
  await final.waitFor();
  assert.ok(await final.locator('.pick').isChecked());
  await page.locator('#selectVisible').click();
  assert.equal(await page.locator('#batchCount').innerText(),'已选 50000 项');
  await page.fill('#query','曲目11111');
  await page.waitForFunction(()=>document.querySelector('#total').innerText==='1 项');
  assert.ok(await tiles.first().locator('.pick').isChecked());
  await page.fill('#query','');
  await page.waitForFunction(()=>document.querySelector('#total').innerText==='50000 项');
  await final.waitFor();
  assert.ok(await scroller.evaluate(s=>s.scrollHeight-s.scrollTop-s.clientHeight<=1),'清空搜索后应回到最后一行');
  assert.ok(await tiles.count()<90);
  await page.locator('#clearSelection').click();
  assert.equal(await page.locator('#batchCount').innerText(),'已选 0 项');
  console.log('PASS 50000 rows, 1200 folders, resize, scroll, search, restore and selection',JSON.stringify(stats));
}

async function supportInteraction(page,dialog,name){
  const tab=dialog.locator('[data-page=about]');
  assert.equal((await tab.innerText()).trim(),'赞助支持');
  await tab.click();
  await page.mouse.move(10,90);
  assert.equal(await dialog.locator('#developerName').innerText(),developer.name);
  assert.equal(await dialog.locator('#developerContact').innerText(),'微信号：'+developer.wechat);
  const avatar=dialog.locator('.portrait'),photo=avatar.locator('img');
  assert.equal(await photo.getAttribute('src'),'developer/avatar.jpg');
  const photoSize=await photo.evaluate(async i=>{await i.decode();return [i.naturalWidth,i.naturalHeight]});
  assert.ok(photoSize.every(s=>s>0),'开发者头像无法显示');
  const controls=dialog.locator('.supportCode');
  assert.equal(await controls.count(),1,'赞助页只允许一个收款入口');
  assert.deepEqual(await controls.locator('b').allTextContents(),['微信支付']);
  const card=dialog.locator('.supportCode.wechat[data-op=zoom-code]');
  const img=card.locator('img');
  await card.waitFor({state:'visible'});
  assert.equal(await img.getAttribute('src'),'developer/wechat.png');
  const dimensions=await img.evaluate(async i=>{
    await i.decode();
    return [i.naturalWidth,i.naturalHeight];
  });
  assert.ok(dimensions.every(s=>s>0),'收款码无法解码');
  assert.match(await dialog.innerText(),/自愿/);
  assert.match(await dialog.innerText(),/免费/);
  assert.ok(!await dialog.locator('#supportUnavailable').isVisible(),'收款码正常时不应出现缺图提示');
  assert.ok(await dialog.locator('.dBody').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'赞助支持页横向溢出 '+name);
  const bounds=await card.boundingBox();
  assert.ok(bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=page.viewportSize().width+1&&bounds.y+bounds.height<=page.viewportSize().height+1,'收款码超出可视区域 '+name);
  await screenshot(page,'support-'+name);
  await img.screenshot({path:path.join(output,'qr-'+name+'-wechat.png')});
  for(const method of ['button','escape','backdrop']){
    await avatar.click();
    const portrait=page.locator('#portraitZoom[open]');
    await portrait.waitFor();
    const full=portrait.locator('img');
    assert.equal(await full.evaluate(i=>i.src),await photo.evaluate(i=>i.src));
    assert.deepEqual(await full.evaluate(async i=>{await i.decode();return [i.naturalWidth,i.naturalHeight]}),photoSize);
    if(method==='button'){
      await page.mouse.move(10,10);
      await screenshot(page,'portrait-'+name);
      await portrait.getByRole('button',{name:'关闭头像大图'}).click();
    }else if(method==='escape')await page.keyboard.press('Escape');
    else await page.mouse.click(4,4);
    await portrait.waitFor({state:'hidden'});
    assert.ok(await avatar.evaluate(el=>document.activeElement===el));
  }
  for(const method of ['escape','button','image']){
    await card.click();
    const zoom=page.locator('#supportZoom[open]');
    await zoom.waitFor();
    const big=zoom.locator('.largeCode img');
    assert.equal(await big.evaluate(i=>i.src),await img.evaluate(i=>i.src));
    assert.deepEqual(await big.evaluate(async i=>{await i.decode();return [i.naturalWidth,i.naturalHeight]}),dimensions);
    const large=await big.boundingBox();
    assert.ok(large&&large.width>(await img.boundingBox()).width,'放大后收款码应更清楚 '+name);
    assert.ok(large.x>=0&&large.y>=0&&large.x+large.width<=page.viewportSize().width+1&&large.y+large.height<=page.viewportSize().height+1,'放大收款码超出可视区域 '+name);
    assert.match(await zoom.locator('#codeHint').innerText(),/微信|扫码/);
    if(method==='escape'){
      await page.mouse.move(5,5);
      await screenshot(page,'support-zoom-'+name);
      await big.screenshot({path:path.join(output,'zoom-'+name+'-wechat.png')});
      await page.keyboard.press('Escape');
    }else if(method==='button')await zoom.getByRole('button',{name:'关闭大图'}).click();
    else await zoom.locator('.largeCode').click();
    await zoom.waitFor({state:'hidden'});
    assert.ok(await card.evaluate(el=>document.activeElement===el),'关闭后焦点应回到微信收款入口');
  }
  await dialog.locator('.contact').click();
  await dialog.locator('.copyResult').filter({hasText:'已复制'}).waitFor();
  assert.equal(await page.evaluate(()=>window.__previewCalls.filter(c=>c.action==='copy-wechat').length),1);
  console.log('PASS 微信赞助、唯一收款码、放大与三种关闭方式',name);
}

async function skinInteraction(page,name){
  const theme=page.locator('#pref-theme'),initial=await theme.inputValue();
  const group=page.locator('#skinOptions');
  const selected=()=>group.locator('input:checked').inputValue();
  const colors=new Set();
  await page.evaluate(()=>{window.__qaAudio=document.querySelector('.tile audio')});
  for(const mode of ['light','dark']){
    await theme.selectOption(mode);
    assert.equal(await selected(),mode==='light'?'original':'ice');
    const choices=group.getByRole('radio');
    assert.equal(await choices.count(),4);
    // Always switch away from the initial value before testing persistence.
    for(const i of mode==='light'?[1,0,2,3]:[0,1,2,3]){
      const choice=choices.nth(i);
      await choice.check();
      const key=await choice.inputValue();
      assert.equal(await page.locator('html').getAttribute('data-audio-skin'),key);
      assert.equal((await page.evaluate(()=>window.api.state())).prefs[mode+'AudioSkin'],key);
      const [cover,preview,stillMounted,overflow]=await page.evaluate(()=>{
        const body=document.querySelector('.preferences .dBody');
        return [getComputedStyle(document.querySelector('.audioCover')).backgroundImage,
          getComputedStyle(document.querySelector('#skinOptions input:checked + .skinPreview')).backgroundImage,
          !!window.__qaAudio && window.__qaAudio===document.querySelector('.tile audio'),body.scrollWidth-body.clientWidth];
      });
      assert.equal(cover,preview);assert.notEqual(cover,'none');assert.ok(stillMounted);assert.equal(overflow,0);
      colors.add(cover);
    }
  }
  assert.equal(colors.size,8);
  for(const [mode,value] of [['light','butter'],['dark','twilight']]){
    await theme.selectOption(mode);assert.equal(await selected(),value);
    await group.locator(mode==='light'?'input[value=original]':'input[value=ice]').check();
  }
  await theme.selectOption(initial);
  await page.evaluate(()=>{delete window.__qaAudio});
  console.log('PASS audio skins, 8 palettes, separate choices, stable media and layout',name);
}

async function preferencesInteraction(page,name){
  const dialog=page.locator('#dialog[open]');
  const close=async()=>{await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})};
  const noDialog=async()=>{await page.waitForTimeout(440);assert.equal(await dialog.count(),0)};
  const state=()=>page.evaluate(()=>window.api.state());
  for(const [type,label] of [['audio',null],['asset','预览大图'],['video','播放视频']]){
    const tile=page.locator('.tile[data-type="'+type+'"]').first();
    await tile.locator('[data-op=more]').click();
    const menu=page.locator('#popover:visible');
    await menu.waitFor();
    assert.equal(await menu.locator('[data-op=preview]').count(),label?1:0);
    assert.equal(await menu.locator('[data-op=speed-menu]').count(),type==='asset'?0:1);
    if(label)assert.equal(await menu.locator('[data-op=preview]').innerText(),label);
    else assert.deepEqual(await menu.locator('button:not([data-op=speed-menu])').allTextContents(),['复制素材','复制文件路径','用系统应用打开','打开所在目录','收藏素材','重命名',name.startsWith('mac')?'移到废纸篓':'移到回收站']);
    await page.keyboard.press('Escape');
    await tile.locator('.cover').click({button:'right',position:{x:40,y:48}});
    assert.equal(await menu.locator('[data-op=preview]').count(),label?1:0);
    await page.keyboard.press('Escape');
  }
  await page.locator('#titlebar [data-op=settings]').click();
  await skinInteraction(page,name);
  await supportInteraction(page,dialog,name);
  await dialog.locator('[data-page=window]').click();
  const login=dialog.locator('#pref-startAtLogin');
  if(name.startsWith('mac')){
    const text=await dialog.innerText();
    assert.match(text,/程序坞/);
    assert.match(text,/菜单栏/);
    assert.doesNotMatch(text,/Windows|任务栏|托盘/);
  }
  assert.ok(!await login.isChecked());
  await page.mouse.move(5,100);
  await screenshot(page,'prefs-window-'+name);
  const switches=await dialog.locator('.switch').evaluateAll(nodes=>nodes.map(input=>{
    const dot=getComputedStyle(input,'::before');
    return [parseFloat(dot.top),parseFloat(dot.bottom),parseFloat(dot.width),parseFloat(dot.height),input.clientHeight];
  }));
  assert.equal(switches.length,4);
  for(const [top,bottom,w,h,track] of switches){
    assert.ok(top>0&&top===bottom&&top+bottom+h===track&&w===h&&h>=18,'开关圆点应饱满且上下居中');
  }
  const launcher=dialog.locator('#pref-showLauncher'),key=dialog.locator('#pref-quickKey');
  const clear=dialog.locator('[data-op=clear-quick-key]'),reset=dialog.locator('[data-op=reset-quick-key]');
  const defaultLabel=name.startsWith('mac')?'⌃ + ⌥ + Z':'Ctrl + Alt + Z';
  assert.equal(await key.locator('span').innerText(),defaultLabel);
  assert.ok(await reset.isDisabled());
  assert.ok(await launcher.isChecked());
  assert.ok(await dialog.locator('#pref-rememberWindow').isChecked());
  assert.ok(await dialog.locator('.quickAccess').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await key.click();await page.keyboard.press('Escape');
  assert.ok(await dialog.isVisible());
  assert.equal((await state()).prefs.quickKey,'Control+Alt+Z');
  await key.click();await page.keyboard.press('k');
  assert.equal(await key.getAttribute('aria-pressed'),'true');
  await page.keyboard.press('Control+Shift+J');
  assert.equal((await state()).prefs.quickKey,'Control+Shift+J');
  await launcher.uncheck();
  assert.ok(!(await state()).prefs.showLauncher);
  assert.ok(await clear.isDisabled());
  await dialog.locator('.dFoot [data-op=keys]').click();
  assert.match(await dialog.locator('#currentQuickKey').innerText(),/J$/);
  await dialog.locator('[data-op=quick-settings]').click();
  await key.click();await page.keyboard.press('Alt+x');
  assert.equal((await state()).prefs.quickKey,'Control+Shift+J');
  assert.match(await dialog.locator('#pref-quickKey-hint').innerText(),/占用/);
  await launcher.check();await clear.click();
  assert.ok(await launcher.isDisabled());
  assert.equal((await state()).prefs.quickKey,'');
  await reset.click();assert.equal((await state()).prefs.quickKey,'Control+Alt+Z');
  assert.equal(await key.locator('span').innerText(),defaultLabel);
  assert.ok(await reset.isDisabled());
  await dialog.locator('.dFoot [data-op=keys]').click();
  assert.equal(await dialog.locator('#currentQuickKey').innerText(),defaultLabel);
  await dialog.locator('[data-op=quick-settings]').click();
  assert.ok(await launcher.isEnabled());
  console.log('PASS 悬浮按钮、快捷键录入、取消、冲突、清除和恢复默认值',name);
  await login.check();assert.ok((await state()).loginStatus.enabled);
  await login.uncheck();assert.ok(!(await state()).loginStatus.enabled);
  await dialog.locator('#pref-startMinimized').selectOption('true');
  await dialog.locator('#pref-rememberWindow').check();
  await dialog.locator('#pref-closeBehavior').selectOption('tray');
  assert.ok(await dialog.locator('#pref-showTray').isChecked());
  await dialog.locator('#pref-showTray').uncheck();
  assert.equal(await dialog.locator('#pref-closeBehavior').inputValue(),'minimize');
  assert.ok((await state()).prefs.startMinimized && (await state()).prefs.rememberWindow);
  await dialog.locator('[data-page=update]').click();
  await page.mouse.move(5,100);
  await page.locator('#toast').waitFor({state:'hidden'});
  await screenshot(page,'prefs-updates-'+name);
  assert.equal(await dialog.locator('#pref-autoUpdate').inputValue(),'false');
  assert.equal(await dialog.locator('#pref-updateReminder').inputValue(),'true');
  await dialog.locator('#pref-updateReminder').selectOption('false');
  await dialog.locator('#pref-autoUpdate').selectOption('true');
  assert.equal((await state()).prefs.updateReminder,false);
  assert.equal((await state()).prefs.autoUpdate,true);
  await close();
  const info={status:'available',version:'1.3.0',size:146800640,date:'2026-12-24',message:'发现新版本 1.3.0。',
    changes:['调整深色音频卡片的渐变配色，播放和音量控制更清晰。','新增更新公告，可选择在后台下载新版本。','支持开机自启动、最小化到托盘和记住主窗口位置。']};
  const emit=v=>page.evaluate(s=>window.__previewUpdate(s),v);
  await emit(info);await noDialog();
  assert.ok(await page.locator('#updateQuick').isHidden());
  await page.locator('#titlebar [data-op=settings]').click();
  await dialog.locator('[data-page=update]').click();
  await dialog.locator('#pref-updateReminder').selectOption('true');
  await emit({...info,version:'1.2.9',status:'downloading',percent:50});await close();
  await page.locator('#dialog.versionDialog[open]').waitFor();
  assert.equal(await dialog.locator('progress').evaluate(p=>p.value),50);
  await close();await emit({...info,version:'1.2.9',status:'ready'});await noDialog();
  await page.locator('#titlebar [data-op=settings]').click();
  await dialog.locator('[data-page=update]').click();
  await dialog.locator('#pref-autoUpdate').selectOption('false');
  await emit(info);await page.waitForTimeout(400);
  assert.equal(await dialog.locator('.prefPanel').count(),1,'公告不得覆盖设置');
  await close();
  await page.locator('#dialog.versionDialog[open]').waitFor();
  assert.equal(await dialog.locator('#updateAction').innerText(),'下载更新');
  assert.equal(await dialog.locator('#updateList li').count(),3);
  assert.ok(await page.locator('#updateQuick').isVisible());
  await page.mouse.move(5,100);await screenshot(page,'notice-'+name);
  assert.equal(await dialog.locator('#laterUpdate').innerText(),'关闭');
  await dialog.locator('#laterUpdate').click();await emit(info);await noDialog();
  await page.locator('#updateQuick').click();
  await emit({...info,status:'downloading',percent:65,message:'正在下载 1.3.0 · 65%'});
  assert.equal(await dialog.locator('progress').evaluate(p=>p.value),65);
  await emit({...info,status:'ready',percent:100,message:'新版本已下载，保存工作后可重启安装。'});
  assert.equal(await dialog.locator('#updateAction').innerText(),name.startsWith('mac')?'打开安装包':'重启并安装');
  if(name.startsWith('mac'))assert.match(await dialog.locator('#updateHint').innerText(),/应用程序/);
  await dialog.locator('#skipUpdate').click();await noDialog();
  assert.ok(await page.locator('#updateQuick').isHidden());
  await emit({...info,version:'1.3.1',status:'ready',changes:['<img src=x onerror=window.invalid=1>']});
  await page.locator('#dialog.versionDialog[open]').waitFor();
  assert.equal(await dialog.locator('#updateList img').count(),0);
  assert.ok((await dialog.locator('#updateList').innerText()).includes('<img'));
  assert.equal(await page.evaluate(()=>window.__previewCalls.filter(c=>c.action==='install').length),0);
  await close();
  console.log('菜单、窗口与启动、后台更新、公告延迟与跨版本提醒验证通过',name);
}
const cards='.card[data-id]';
async function gesture(page,handle){
  const box=await handle.boundingBox();
  const x=box.x+Math.min(36,box.width/2),y=box.y+box.height/2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+45,y+12,{steps:9});
  await page.mouse.up();
}
async function batchInteraction(page,data,name) {
  const tile=type=>page.locator('.tile[data-type="'+type+'"]').first();
  const selected=()=>page.locator('.tile.picked').count();
  const calls=kind=>page.evaluate(k=>window.__previewCalls.filter(c=>c.kind===k),kind);
  const start=await page.locator('#scroller').evaluate(el=>el.getBoundingClientRect().top);
  const copies=async()=> (await calls('file')).filter(x=>x.action==='copy').length;
  const oldCopies=await copies();
  await page.locator('#startBatch').click();
  assert.equal(await page.locator('#scroller').evaluate(el=>el.getBoundingClientRect().top),start);
  const chosen=[];
  for(const type of ['asset','audio','video']){
    await page.locator('[data-kind="'+type+'"]').click();
    const card=tile(type);
    const label=await card.locator('.truncate').textContent();
    chosen.push(data.items.find(f=>f.name===label).path);
    await card.locator(type==='audio'?'.tileInfo .fileHandle':'.pick').click();
    assert.equal(await selected(),1);
    assert.ok(await card.locator('.pick').isChecked());
  }
  await page.locator('[data-kind=all]').click();
  assert.equal(await selected(),3);
  assert.equal(await page.locator('#batchCount').innerText(),'已选 3 项');
  assert.equal(await copies(),oldCopies,'选择不应触发单文件复制');
  await page.locator('#toast').waitFor({state:'hidden'});
  await screenshot(page,'batch-'+name);
  const bounds=await page.locator('#batchBar').boundingBox();
  const main=await page.locator('main').boundingBox();
  assert.ok(bounds.x>=main.x&&bounds.x+bounds.width<=main.x+main.width+1,'批量选择栏溢出');
  await page.locator('#copySelection').click();
  assert.deepEqual((await calls('file')).at(-1).p,chosen);
  assert.equal((await calls('file')).at(-1).action,'copy-many');
  await page.keyboard.press('Control+c');
  assert.equal((await calls('file')).filter(x=>x.action==='copy-many').length,2);
  let n=(await calls('drag')).length;
  for (const handle of [tile('asset').locator('.cover .fileHandle'),tile('audio').locator('.tileInfo .fileHandle'),page.locator('#batchHandle')]) {
    await handle.scrollIntoViewIfNeeded();
    await gesture(page,handle);
    const history=await calls('drag');
    assert.equal(history.length,++n);
    assert.deepEqual(history.at(-1).p,chosen,'多选需要一次发送整组原文件');
    assert.equal(await selected(),3,'拖动结束不应改变勾选');
  }
  await gesture(page,page.locator('.tile:not(.picked) .cover .fileHandle').first());
  assert.equal((await calls('drag')).length,n,'未勾选卡片不应发出文件');
  await page.locator('[data-kind=audio]').click();
  await page.locator('#selectVisible').click();
  assert.equal(await selected(),2);
  await page.locator('#selectVisible').click();
  assert.equal(await selected(),0);
  assert.equal(await page.locator('#batchCount').innerText(),'已选 2 项');
  await page.locator('#clearSelection').click();
  assert.ok(await page.locator('#copySelection').isDisabled());
  await page.locator('[data-kind=all]').click();
  await page.locator('.tile .pick').first().click();
  await page.locator('.tile .pick').nth(4).click({modifiers:['Shift']});
  assert.equal(await selected(),5);
  await page.keyboard.press('Control+a');
  assert.equal(await selected(),data.items.length);
  await page.keyboard.press('Escape');
  assert.equal(await selected(),0);
  assert.ok(await page.locator('#batchBar').isHidden());
  assert.equal(await copies(),oldCopies);
  await page.locator('.tile .tileInfo .truncate').first().click({modifiers:['Control']});
  assert.equal(await selected(),1);
  await page.locator('[data-op=end-batch]').click();
  console.log('批量勾选、跨筛选、整组拖拽与复制验证通过',name);
}
async function addLibraries(page) {
  const dialog=page.locator('#dialog[open]');
  const state=()=>page.evaluate(()=>window.api.state());
  const calls=kind=>page.evaluate(k=>window.__previewCalls.filter(c=>c.kind===k),kind);
  const name=dialog.locator('#libraryName'),create=dialog.locator('[data-op=create-library]');
  const openImport=async()=>page.locator('#normalOps [data-op=import]').click();
  const drop=async()=>page.evaluate(()=>{
    const dt=new DataTransfer();
    dt.setData('text/html','<img src="data:image/png;base64,AA==">');
    window.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,cancelable:true,bubbles:true}));
  });
  await page.locator('#empty [data-op=add]').click();
  assert.ok(await create.isDisabled());
  await name.fill('不合法/目录');assert.ok(await create.isDisabled());
  await name.fill('旅行影像');
  const base=(await state()).libraryBase;
  assert.equal(await dialog.locator('#libraryBase').inputValue(),base);
  assert.equal(await dialog.locator('#libraryPath').textContent(),base+'\\旅行影像');
  await page.mouse.move(5,100);
  await screenshot(page,'new-library');
  await dialog.locator('[data-op=choose-base]').click();
  assert.equal(await name.inputValue(),'旅行影像','保留手动填写的库名');
  assert.equal(await dialog.locator('#libraryPath').textContent(),'E:\\创作素材\\音乐');
  await dialog.locator('[data-op=reset-base]').click();
  assert.equal(await dialog.locator('#libraryPath').textContent(),base+'\\旅行影像');
  assert.equal(await name.inputValue(),'旅行影像');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.equal((await state()).roots.length,0);
  // A drag with HTML only has no FileList entries. Its token must survive
  // creating the first managed library and be consumed exactly once.
  await drop();
  await page.locator('.tile[data-type=asset]').first().waitFor();
  assert.equal(await dialog.count(),0,'首次拖入不要求命名');
  const first=(await state()).roots[0];
  assert.equal(first.path,base+'\\我的素材库');assert.ok(first.managed);
  assert.deepEqual((await calls('drop')).map(r=>r.files),[0]);
  assert.equal((await calls('import')).at(-1).dest,first.path);
  assert.equal((await calls('import')).at(-1).mode,'drop');
  await openImport();
  assert.equal(await dialog.locator('#dest').inputValue(),first.path);
  await page.locator('#toast').waitFor({state:'hidden'});
  await page.mouse.move(5,100);await screenshot(page,'import-library');
  await dialog.locator('[data-op=do-import]').click();
  const file=page.locator('.tile[data-type=file]').first();
  await file.waitFor();
  assert.equal(await file.locator('.tileInfo .truncate').textContent(),'剪辑清单.pdf');
  assert.equal(await file.locator('img,audio,video,[data-op=preview],.fileSpeed').count(),0);
  await page.locator('#toast').waitFor({state:'hidden'});
  await page.mouse.move(5,100);await screenshot(page,'import-result');
  await file.locator('[data-op=more]').click();
  assert.equal(await page.locator('#popover [data-op=preview],#popover [data-op=speed-menu]').count(),0);
  await page.keyboard.press('Escape');
  await openImport();await dialog.locator('[data-op=import-folder]').click();
  await page.locator('#name').getByText('外景',{exact:true}).waitFor();
  assert.equal(await page.locator('.tile').count(),0);
  assert.deepEqual((await calls('import')).map(c=>c.mode),['drop','files','folder']);
  await page.locator('#folders .label').filter({hasText:'分镜'}).first().click();
  assert.equal(await page.locator('.tile[data-type=file]').count(),1);
  await drop();
  await page.waitForFunction(()=>window.__previewCalls.filter(c=>c.kind==='import').length===4);
  assert.equal((await calls('import')).at(-1).dest,first.path+'\\外景\\分镜');
  assert.equal(await dialog.count(),0);
  const library=title=>page.locator('#folders').getByText(title,{exact:true}).first();
  const entry=async(target,op,title)=>{
    await target.click({button:'right'});
    await page.locator('#popover [data-op='+op+']').click();
    await dialog.locator('#folderName').fill(title);
    await dialog.locator('#folderName').press('Enter');
    await dialog.waitFor({state:'hidden'});
  };
  await entry(library('我的素材库'),'rename-folder','夏日来信');
  assert.equal(await page.locator('#name').textContent(),'分镜');
  await entry(library('夏日来信'),'new-child','第 01 集');
  const episode=page.locator('#folders .libraryRow').filter({hasText:'第 01 集'});
  const iconLeft=()=>episode.evaluate(el=>el.querySelector(':scope > svg').getBoundingClientRect().left);
  const beforeChild=await iconLeft();
  assert.equal(await episode.locator('.arrow').count(),0);
  await page.locator('#scroller').click({button:'right',position:{x:77,y:80}});
  await page.locator('#popover [data-op=new-child]').click();
  await dialog.locator('#folderName').fill('人设图');
  await page.locator('#toast').waitFor({state:'hidden'});
  await screenshot(page,'new-child');
  await dialog.locator('[data-op=save-folder]').click();
  await episode.locator('.arrow').waitFor();
  const shift=await iconLeft()-beforeChild;
  assert.ok(shift>=20&&shift<=25,'首次创建子库后，库名应自动让出一个展开按钮的位置');
  for(const title of ['场景图','道具图'])await entry(library('第 01 集'),'new-child',title);
  const dragTo=async label=>label.evaluate(el=>{
    const dt=new DataTransfer();dt.setData('text/html','<img src="data:image/png;base64,AA==">');
    el.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,cancelable:true,bubbles:true}));
  });
  await dragTo(library('人设图'));
  await page.waitForFunction(()=>document.querySelector('#name').textContent==='人设图'&&document.querySelector('#importStatus').hidden);
  assert.ok((await calls('import')).at(-1).dest.endsWith('\\第 01 集\\人设图'));
  await page.locator('#toast').waitFor({state:'hidden'});
  await library('第 01 集').click({button:'right'});
  for(const op of ['new-child','rename-folder','delete-folder'])assert.equal(await page.locator('#popover [data-op='+op+']').count(),1);
  await screenshot(page,'folder-menu');
  await page.keyboard.press('Escape');
  await page.locator('#layoutSwitch').click();
  assert.equal(await page.locator('#folders .level').count(),1);
  await page.mouse.move(5,100);await screenshot(page,'episode-top');
  await page.locator('#folders .levelUp').click();
  assert.equal(await page.locator('#name').textContent(),'第 01 集');
  await page.locator('#layoutSwitch').click();await page.locator('#layoutSwitch').click();
  assert.equal(await page.locator('.tile').count(),0);
  console.log('PASS first drop without naming, root rename, child creation via node and blank area, targeted drop, navigation by level');
  await page.locator('.sideTop [data-op=manage]').click();
  await dialog.locator('[data-op=pick]').click();
  await dialog.locator('[data-op=choose-base]').click();
  const chosen='E:\\创作素材\\音乐';
  const pick=async path=>{
    await page.evaluate(path=>window.__nextChoice=path,path);
    await dialog.locator('[data-op=choose-base]').click();
  };
  assert.equal(await name.inputValue(),'音乐');
  assert.equal(await dialog.locator('#libraryPath').textContent(),chosen);
  assert.equal(await create.innerText(),'添加素材库');
  await page.mouse.move(5,100);
  await screenshot(page,'reference-library');
  await pick('E:\\创作素材\\作品');
  await page.evaluate(()=>{window.__libraryError='库路径重叠。所选文件夹包含已登记的库路径「分镜」（找不到原文件夹）。\n已登记路径　E:\\创作素材\\作品\\分镜\n如需改用上级文件夹，请在「管理」中移除对应的库记录并保存，再重新添加。移除记录会保留磁盘文件。'});
  await create.click();
  const warning=dialog.locator('#libraryError');
  await warning.waitFor();
  assert.match(await warning.innerText(),/「分镜」.*找不到原文件夹/);
  assert.equal(await dialog.locator('#libraryPath').textContent(),'E:\\创作素材\\作品');
  await page.mouse.move(5,100);await screenshot(page,'library-overlap');
  await page.evaluate(()=>{delete window.__libraryError});
  await pick('E:\\创作素材\\剧照');
  assert.ok(await warning.isHidden());
  assert.equal(await name.inputValue(),'剧照');
  await pick('');
  assert.equal(await name.inputValue(),'剧照','取消选择保留之前的文件夹');
  await pick(chosen);
  assert.equal(await name.inputValue(),'音乐');
  await name.fill('');
  assert.ok(await create.isEnabled(),'库名留空仍可以使用文件夹名称');
  assert.equal(await dialog.locator('#libraryPath').textContent(),chosen);
  await name.fill('音乐与音效');
  assert.equal(await dialog.locator('#libraryPath').textContent(),chosen);
  await screenshot(page,'reference-alias');
  await create.click();
  await page.waitForFunction(async()=> (await window.api.state()).roots.length===2);
  const second=(await state()).roots[1];
  assert.ok(second.path===chosen&&second.managed&&second.attached);
  assert.equal(second.name,'音乐与音效');
  assert.equal(await page.locator('#crumb').textContent(),chosen);
  console.log('PASS default location creates a folder, external choice uses the exact path, autofill, reset, cancel and alias');
  assert.equal((await calls('createLibrary')).length,2);
  await page.locator('#quick [data-route=all]').click();
  await drop();await dialog.locator('#dest').selectOption(second.path);
  await dialog.locator('[data-op=do-drop]').click();
  await dialog.waitFor({state:'hidden'});
  assert.equal((await calls('import')).at(-1).dest,second.path);
  assert.equal((await state()).roots.length,2,'拖入文件不能创建额外素材库');
  console.log('PASS managed library creation, chat drop without file path, generic and folder import, nested target and multiple libraries');
}

async function bulkRemoval(page){
  const modal=page.locator('#dialog[open]');
  const open=async()=>page.locator('.sideTop [data-op=manage]').click();
  const remove=modal.locator('#removeEnabled'),rows=modal.locator('[data-root]');
  const save=async()=>modal.locator('[data-op=save-roots]').click();
  const state=()=>page.evaluate(()=>window.api.state());
  const before=await state();
  await open();
  await modal.locator('#siteName').fill('示例网站');
  await modal.locator('#siteUrl').fill('https://example.org/');
  await modal.locator('[data-op=site-add]').click();
  await save();
  await open();
  assert.equal(await remove.evaluate(b=>b.nextElementSibling.dataset.op),'enable');
  await modal.locator('[data-op=disable]').click();
  assert.ok(await remove.isDisabled());
  await modal.locator('[data-op=enable]').click();
  await remove.click();
  assert.equal(await rows.count(),0);
  assert.ok(await remove.isDisabled());
  assert.equal(await modal.locator('[data-remove-site]').count(),1);
  assert.deepEqual((await state()).roots,before.roots);
  await modal.locator('[data-op=undo-remove]').click();
  assert.equal(await rows.count(),2);
  await rows.first().locator('input[type=checkbox]').uncheck();
  await remove.click();
  assert.equal(await rows.count(),1);
  await screenshot(page,'library-removal');
  await modal.locator('.dFoot [data-op=cancel]').click();
  assert.deepEqual((await state()).roots,before.roots);
  await open();
  await rows.first().locator('input[type=checkbox]').uncheck();
  await remove.click();
  await save();
  assert.deepEqual((await state()).roots,[{...before.roots[0],enabled:false}]);
  assert.equal((await state()).links.length,1);
  await open();
  assert.ok(await remove.isDisabled());
  await modal.locator('[data-op=enable]').click();
  await remove.click();await save();
  assert.equal((await state()).roots.length,0);
  assert.equal((await state()).links.length,1);
  assert.equal(await page.locator('#grid .tile').count(),0);
  console.log('PASS bulk remove enabled roots only, undo, cancel, keep sites, save empty library');
}

async function speedInteraction(page,name){
  const toggle=page.locator('#speedToggle'),strip=page.locator('#speedStrip');
  const pick=async rate=>{
    await toggle.click();
    await strip.locator('[data-speed="'+rate+'"]').click();
    assert.ok(await strip.isHidden());
    assert.equal(await page.locator('#speedLabel').innerText(),rate+' 倍速');
  };
  const type=kind=>page.locator('#types [data-kind='+kind+']').click();
  const audio=page.locator('.tile[data-type=audio]'),video=page.locator('.tile[data-type=video]');
  const rateOf=el=>el.evaluate(m=>[m.playbackRate,m.defaultPlaybackRate]);
  const override=async (tile,rate)=>{
    await tile.locator('[data-op=more]').click();
    await page.locator('#popover [data-op=speed-menu]').click();
    if(rate===1.25&&name==='light')await screenshot(page,'speed-one');
    await page.locator('#popover [data-rate="'+rate+'"]').click();
    assert.ok(await page.locator('#popover').isHidden());
  };
  assert.equal(await toggle.innerText(),'倍速播放');
  assert.equal(await toggle.evaluate(el=>el.classList.contains('chosen')),false);
  await toggle.click();
  assert.deepEqual(await strip.locator('button').allTextContents(),['1 倍','1.25 倍','1.5 倍','2 倍']);
  assert.equal(await strip.locator('[aria-pressed=true]').getAttribute('data-speed'),'1');
  await page.mouse.move(2,2);
  await page.waitForTimeout(165);
  const box=await strip.boundingBox(),button=await toggle.boundingBox(),layout=await page.locator('#layoutSwitch').boundingBox();
  assert.ok(box.x+box.width<=page.viewportSize().width&&button.x+button.width<layout.x,name+' 倍速按钮被挤出工具栏');
  if(name==='light')assert.ok(box.x>button.x+button.width&&box.x+box.width<layout.x);
  await screenshot(page,'speed-'+name);
  await page.keyboard.press('Escape');assert.ok(await strip.isHidden());
  for(const rate of [1,1.25,1.5,2])await pick(rate);
  await page.mouse.move(2,2);
  assert.ok(await toggle.evaluate(el=>el.classList.contains('chosen')&&getComputedStyle(el.querySelector('span')).color!==getComputedStyle(el).color));
  await screenshot(page,'speed-selected-'+name);
  for(const kind of ['asset','video','audio','all']){
    await type(kind);assert.ok(await toggle.isVisible());
    assert.equal(await page.locator('#speedLabel').innerText(),'2 倍速');
  }
  await type('audio');
  const first=audio.first().locator('audio'),second=audio.nth(1).locator('audio');
  assert.deepEqual(await rateOf(first),[2,2]);
  assert.deepEqual(await rateOf(second),[2,2]);
  await override(audio.first(),1.25);
  assert.deepEqual(await rateOf(first),[1.25,1.25]);
  assert.deepEqual(await rateOf(second),[2,2]);
  await pick(1.5);
  assert.deepEqual(await rateOf(first),[1.25,1.25]);
  assert.deepEqual(await rateOf(second),[1.5,1.5]);
  await first.evaluate(m=>m.playbackRate=1.75);
  await page.waitForFunction(()=>document.querySelector('.tile .fileSpeed')?.innerText==='1.75×');
  await type('asset');await type('audio');
  assert.deepEqual(await rateOf(first),[1.75,1.75]);
  await override(audio.first(),'global');
  assert.deepEqual(await rateOf(first),[1.5,1.5]);
  await type('video');
  await video.first().locator('.play-video').click();
  const player=page.locator('#stage video');
  assert.deepEqual(await rateOf(player),[1.5,1.5]);
  await page.waitForFunction(()=>document.querySelector('#stage video')?.currentTime>0.08);
  const grip=page.locator('#viewerFoot .viewerDrag');
  assert.equal(await grip.innerText(),'拖出素材');
  assert.ok(await page.locator('#viewerFoot').evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.equal(await page.locator('#viewerHead b').getAttribute('draggable'),'true');
  assert.equal(await player.getAttribute('draggable'),'false');
  await gesture(page,grip);
  const paused=await player.evaluate(m=>({paused:m.paused,time:m.currentTime}));
  assert.ok(paused.paused&&paused.time>0);
  await page.waitForTimeout(100);
  assert.equal(await player.evaluate(m=>m.currentTime),paused.time);
  await screenshot(page,'paused-video-'+name);
  await page.keyboard.press('Escape');
  await override(video.first(),1);
  await video.first().locator('.play-video').click();
  assert.deepEqual(await rateOf(player),[1,1]);
  await page.keyboard.press('Escape');
  await override(video.first(),'global');
  await type('all');await pick(1);
  assert.deepEqual(await page.evaluate(async()=> (await window.api.state()).playback.overrides),[]);
  console.log('PASS speed selector, native override, global & per-item playback, audio/video and four filters',name);
}

async function nestedNavigation(page,data) {
  const folder=name=>page.locator('#quick,#folders').getByText(name,{exact:true}).first();
  const original=page.viewportSize();
  for(const size of [original,{width:900,height:570}]){
    await page.setViewportSize(size);
    await quickNavigation(page,true);
    await folder('镜头素材').click();
    const geometry=await page.evaluate(()=>{
      const rect=s=>document.querySelector(s).getBoundingClientRect();
      const quick=rect('#quick .nav'),row=rect('#folders .level');
      const strip=document.querySelector('#quick'),first=strip.querySelector('[data-folder]');
      return {gap:row.top-quick.bottom,offsets:['.sideTop','.folderSearch','.topActions'].map(s=>rect(s).top-quick.top),
        rootStart:first.getBoundingClientRect().left-rect('#quick').left+strip.scrollLeft,
        visibleRoots:[...strip.querySelectorAll('[data-folder] .label')].filter(el=>{
          const r=el.getBoundingClientRect();
          return r.width>0&&r.left>=rect('#quick').left&&r.right<=rect('#quick').right;
        }).length,
        overflow:document.documentElement.scrollWidth-innerWidth};
    });
    assert.ok(geometry.rootStart>0&&geometry.rootStart<=134,'顶部快捷入口为主库留出的空间不足 '+JSON.stringify(geometry));
    assert.equal(geometry.visibleRoots,2,'主库名称应继续显示');
    console.log('PASS top icon navigation',size.width,'first library offset',geometry.rootStart);
    assert.ok(geometry.gap>=0&&geometry.gap<=4,'两排之间只允许横向滚动条占用空间 '+JSON.stringify(geometry));
    assert.ok(geometry.offsets.every(n=>Math.abs(n)<=1)&&geometry.overflow<=0,'顶部控件应对齐并留在窗口内');
    if(size.width===900){
      await screenshot(page,'top-compact');
      // Keep the two real fixture libraries and fill the remaining width
      // with two more names. No additional directories are read from disk.
      await page.evaluate(db=>{
        for(const name of ['人设','道具']){
          const path='E:\\测试素材\\'+name;
          db.folders.push({path,root:path,parent:'',name});
        }
        window.__previewIndex(db);
      },data);
      const strip=page.locator('#quick');
      await strip.locator('[data-folder]').last().waitFor();
      assert.equal(await strip.locator('[data-folder]').count(),4);
      assert.ok(await strip.evaluate(el=>el.scrollWidth<=el.clientWidth),'窄窗口应完整显示四个示例库');
      await page.locator('#side').screenshot({path:path.join(output,'top-icons.png'),animations:'disabled'});
      await page.evaluate(db=>window.__previewIndex(db),data);
    }
  }
  await page.setViewportSize(original);
  await folder('场景参考').click();
  await folder('远景').click();
  await page.locator('.card[data-id]').filter({hasText:'云海日出'}).waitFor();
  assert.equal(await page.locator('.card[data-id]').filter({hasText:'霞光山脊'}).count(),0);
  const ys=await Promise.all(['镜头素材','场景参考','远景'].map(async name=>Math.round((await folder(name).boundingBox()).y)));
  assert.ok(ys[0]<ys[1]&&Math.abs(ys[1]-ys[2])<=2,'第一排主库和第二排子库 '+ys);
  assert.equal(await page.locator('#folders .level').count(),1);
  await page.evaluate(()=>window.__previewLegacy(true));
  const legacyTile=page.locator('.card[data-id]').filter({hasText:'云海日出'});
  const source=data.items.find(item=>item.name.includes('云海日出')).path;
  const trashCalls=()=>page.evaluate(()=>window.__previewCalls.filter(c=>c.kind==='trash').map(c=>c.file));
  const menu=page.locator('#popover:visible');
  await legacyTile.click({button:'right'});
  assert.equal(await menu.locator('[data-op=rename]').count(),0);
  assert.equal(await menu.locator('[data-op=trash]').innerText(),'移到回收站');
  await screenshot(page,'legacy-delete');
  await menu.locator('[data-op=trash]').click();
  assert.deepEqual(await trashCalls(),[source]);
  assert.ok(await legacyTile.isVisible(),'取消后旧库素材应继续显示');
  await legacyTile.focus();
  await page.keyboard.press('F2');
  assert.equal(await page.locator('dialog[open] #newName').count(),0);
  await page.keyboard.press('Shift+Delete');
  await page.keyboard.press('Control+Delete');
  await legacyTile.dispatchEvent('keydown',{key:'Delete',code:'Delete',repeat:true,bubbles:true});
  await page.locator('#query').press('Delete');
  await page.locator('#startBatch').click();
  await legacyTile.press('Delete');
  await page.keyboard.press('Escape');
  await legacyTile.press('Space');
  await page.locator('#viewer[open]').waitFor();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  await page.locator('#viewer[open]').waitFor({state:'hidden'});
  assert.deepEqual(await trashCalls(),[source],'组合键、按键重复、输入框、批量和预览不能触发删除');
  await legacyTile.press('Delete');
  assert.deepEqual(await trashCalls(),[source,source]);
  await page.evaluate(()=>document.activeElement.blur());
  const other=page.locator('.card[data-id]').filter({hasText:'松林薄雾'});
  const otherFile=data.items.find(item=>item.name.includes('松林薄雾')).path;
  await other.hover();
  await page.keyboard.press('Delete');
  assert.deepEqual(await trashCalls(),[source,source,otherFile],'鼠标移到另一张卡片后应请求删除当前悬停的素材');
  await page.evaluate(()=>window.__previewLegacy(true,true));
  await legacyTile.click({button:'right'});
  assert.equal(await menu.locator('[data-op=trash],[data-op=rename]').count(),0,'仅查看目录不允许删除或改名');
  await page.keyboard.press('Escape');
  await legacyTile.press('Delete');
  assert.deepEqual(await trashCalls(),[source,source,otherFile],'仅查看目录不能通过 Delete 删除原件');
  await page.evaluate(()=>{document.querySelector('#toast').hidden=true;window.__previewLegacy(true)});
  console.log('PASS legacy file menu and Delete, cancellation, read-only and keyboard safeguards');
  for(const [i,label] of ['镜头素材','远景'].entries()){
    await folder(label).click({button:'right'});
    const action=page.locator('#popover:visible [data-op=new-child]');
    assert.equal(await action.innerText(),'新建子库');
    assert.ok((await action.getAttribute('data-dir')).endsWith(label));
    if(i===1){
      assert.equal(await page.locator('#popover [data-op=delete-folder]').count(),0);
      await screenshot(page,'legacy-menu');
    }
    await action.click();
    assert.ok((await page.locator('#folderParentPath').innerText()).endsWith(label));
    await page.locator('#dialog .dFoot [data-op=cancel]').click();
  }
  await page.evaluate(()=>window.__previewLegacy(false));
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

