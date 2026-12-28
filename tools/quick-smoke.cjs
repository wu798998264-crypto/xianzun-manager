'use strict';
// Two isolated app launches. Use the real preloads and BrowserWindows, without
// foregrounding them or injecting keystrokes into the desktop.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const {setTimeout:wait} = require('node:timers/promises');
const output = path.join(__dirname,'..','qa-output');
const verifyDefault = process.argv.includes('--verify-default');
const shortcut = verifyDefault ? 'Control+Alt+Z' : 'Control+Alt+Shift+F11';
if (!process.versions.electron) {
  fs.mkdirSync(output,{recursive:true});
  const home = fs.mkdtempSync(path.join(output,'quick-'));
  fs.writeFileSync(path.join(home,'library.json'),JSON.stringify({
    prefs:{showTray:false,closeBehavior:'exit',rememberWindow:false,updateReminder:false,quickKey:verifyDefault?'Alt+K':shortcut}
  }));
  for (const phase of ['save','restore']) {
    require('node:child_process').execFileSync(require('electron'),[__filename,phase,home,...(verifyDefault?['--verify-default']:[])],
      {stdio:'inherit',windowsHide:true,timeout:50000});
  }
} else {
  const {app,BrowserWindow,globalShortcut,screen} = require('electron');
  const [phase,home] = process.argv.slice(2);
  assert.equal(path.dirname(home),output);
  app.setPath('userData',home);
  app.setPath('sessionData',home);
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  const disk = () => JSON.parse(fs.readFileSync(path.join(home,'library.json'),'utf8'));
  const saved = disk();
  const callbacks = new Map();
  // Reserve only the two test combinations, for the lifetime of this process.
  const register = globalShortcut.register.bind(globalShortcut), unregister = globalShortcut.unregister.bind(globalShortcut);
  const replacement = 'Control+Alt+Shift+F12';
  globalShortcut.register = (key,fn) => {
    assert.ok([shortcut,replacement].includes(key));
    if (!register(key,fn)) return false;
    callbacks.set(key,fn);
    return true;
  };
  globalShortcut.unregister = key => { callbacks.delete(key); unregister(key); };
  let owner, button, visible = false, focused = false, buttonVisible = false;
  const deadline = setTimeout(()=>{console.error('Quick access smoke timed out');app.exit(2)},35000);
  async function until(check,name) {
    for (let i=0;i<130;i++) { if (await check()) return; await wait(45); }
    throw Error('Timeout: '+name);
  }
  app.on('browser-window-created',(_e,w)=>{
    w.webContents.setBackgroundThrottling(false);
    if (owner) {
      button = w;
      w.showInactive = () => { buttonVisible = true; };
      w.hide = () => { buttonVisible = false; };
      w.isVisible = () => buttonVisible;
      w.once('closed',()=>{buttonVisible=false});
      return;
    }
    owner = w;
    w.isFocused = () => focused;
    w.isVisible = () => visible;
    w.focus = () => { focused=true; w.emit('focus'); };
    w.show = () => { visible=true; w.emit('show'); w.focus(); };
    w.hide = () => { visible=false; focused=false; w.emit('blur'); w.emit('hide'); };
    w.once('ready-to-show',()=>setImmediate(()=>run().catch(e=>{ console.error(e); app.exit(1); })));
  });
  async function run() {
    const js = code => owner.webContents.executeJavaScript(code,true);
    const command = (key,val) => js('api.command('+JSON.stringify(key)+','+JSON.stringify(val)+')');
    const pref = (key,val) => js('api.pref('+JSON.stringify(key)+','+JSON.stringify(val)+')');
    const toggle = () => {assert.equal(callbacks.size,1);[...callbacks.values()][0]()};
    const checkLauncher = async () => {
      const helpers=BrowserWindow.getAllWindows().filter(w=>w!==owner);
      assert.deepEqual(helpers.map(w=>w.id),[button.id],'only the launcher may float beside the main window');
      assert.match(button.webContents.getURL(),/\/launcher\.html$/);
      assert.equal(await button.webContents.executeJavaScript('document.querySelectorAll("button").length'),1);
    };
    await until(()=>visible && js('!!document.querySelector("#theme svg")'),'initialized main UI');
    assert.equal(app.getPath('userData'),home);
    assert.ok(await js('api.state().then(s=>s.globalKey&&s.prefs.rememberWindow)'));
    const registered = phase==='save'?shortcut:replacement;
    assert.ok(globalShortcut.isRegistered(registered));
    if (verifyDefault) {
      assert.equal(await js('api.state().then(s=>s.defaultQuickKey)'),'Control+Alt+Z');
      assert.equal(await js('api.state().then(s=>s.prefs.quickKey)'),registered);
      console.log('PASS native shortcut registered',phase,registered);
    }
    if (phase==='save') {
      const area = screen.getPrimaryDisplay().workArea;
      const rect = {x:area.x+27,y:area.y+35,width:Math.min(1080,area.width-54),height:Math.min(660,area.height-70)};
      owner.setBounds(rect);
      await wait(130);
      const before = owner.getBounds();
      await pref('theme','dark');await pref('nav','right');await pref('leftWidth',256);await pref('size',5);
      await command('pin');
      await command('quick-record',true);
      assert.ok(!globalShortcut.isRegistered(shortcut));
      await pref('quickKey',replacement);
      await command('quick-record',false);
      assert.ok(globalShortcut.isRegistered(replacement) && !globalShortcut.isRegistered(shortcut));
      toggle();
      await until(()=>buttonVisible,'launcher appeared');
      await checkLauncher();
      assert.ok(!visible && button.isAlwaysOnTop() && !button.isFocusable());
      const input = source => button.webContents.executeJavaScript(source,true);
      await input('document.images[0].decode()');
      assert.deepEqual(await input('[innerWidth,innerHeight,document.querySelector(".tile").offsetWidth,document.images[0].width]'),[48,48,36,34]);
      console.log('PASS single floating launcher, 36 DIP tile in 48 DIP window');
      assert.ok(await input('!window.api && !!window.launcher && !window.require && !!document.querySelector("#launcher")'));
      const capture = await button.webContents.capturePage();
      assert.ok(!capture.isEmpty());
      fs.writeFileSync(path.join(output,'launcher.png'),capture.toPNG());
      const start = button.getBounds();
      const debug=button.webContents.debugger;
      debug.attach('1.3');
      const mouse=(type,x,y)=>debug.sendCommand('Input.dispatchMouseEvent',{
        type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1
      });
      try {
        await mouse('mousePressed',32,32);
        await mouse('mouseMoved',10,37);
        await until(()=>button.getBounds().x!==start.x,'move while dragging');
        await mouse('mouseReleased',32,32);
        await until(()=>disk().launcherPosition,'persisted drag');
        assert.ok(!visible && buttonVisible);
        assert.notEqual(button.getBounds().x,start.x);
        assert.deepEqual(button.getPosition(),Object.values(disk().launcherPosition));
        const origin = button.getBounds();
        const target = {x:area.x + Math.round(area.width/2),y:area.y + 25};
        await input(`launcher.pointer('down',${origin.x+16},${origin.y+16});
          launcher.pointer('move',${target.x},${target.y});
          launcher.pointer('up',${target.x},${target.y});
          document.querySelector('#launcher').dispatchEvent(new PointerEvent('pointerleave'))`);
        await until(()=>disk().launcherDock==='top' && button.getBounds().height===22,'folded native window');
        assert.equal(button.getBounds().y,area.y);
        assert.ok(!visible && buttonVisible);
        await until(()=>input('document.documentElement.classList.contains("docked") && innerHeight===22 && document.images[0].width===20'),'small top icon');
        await wait(200);
        fs.writeFileSync(path.join(output,'launcher-docked.png'),(await button.webContents.capturePage()).toPNG());
        await input('document.querySelector("#launcher").dispatchEvent(new PointerEvent("pointerenter"))');
        await until(()=>input('innerHeight===48 && document.images[0].width===34'),'expanded top icon');
        await wait(200);
        fs.writeFileSync(path.join(output,'launcher-expanded.png'),(await button.webContents.capturePage()).toPNG());
        console.log('PASS snap to top, folded native hit area, hover expansion and no accidental open');
        await mouse('mousePressed',30,30);
        await mouse('mouseReleased',31,30);
      } finally {debug.detach();}
      await until(()=>visible && focused && !buttonVisible,'click restores main');
      assert.deepEqual(owner.getBounds(),before);
      assert.deepEqual(disk().windowPlacement,{...owner.getNormalBounds(),maximized:false,pinned:true});
      assert.equal(await js('document.documentElement.classList.contains("dark")'),true);
      await pref('showLauncher',false);
      assert.ok(button.isDestroyed());
      toggle();await wait(220);
      assert.ok(!visible && BrowserWindow.getAllWindows().length===1);
      toggle();assert.ok(visible);
      console.log('PASS native hotkey replacement, drag, one click, unchanged layout, shortcut-only toggle',JSON.stringify(before));
    } else {
      const {maximized,pinned,...bounds} = saved.windowPlacement;
      assert.ok(!maximized && pinned && owner.isAlwaysOnTop());
      assert.deepEqual(owner.getBounds(),bounds);
      assert.ok(await js('document.querySelector("#pin").classList.contains("on")&&document.documentElement.matches(".dark.right")&&document.querySelector("#size").value==="5"'));
      assert.equal(await js('api.state().then(s=>s.prefs.leftWidth)'),256);
      toggle();await wait(230);assert.ok(!visible && !button);
      toggle();assert.ok(visible);
      await pref('showLauncher',true);
      focused=false;owner.emit('blur');
      await until(()=>buttonVisible,'launcher on blur');
      await checkLauncher();
      assert.deepEqual(button.getPosition(),Object.values(saved.launcherPosition));
      assert.equal(saved.launcherDock,'top');
      await until(()=>button.webContents.executeJavaScript('innerHeight===22 && document.documentElement.classList.contains("docked")'),'restored top dock');
      const {x,y} = button.getBounds();
      await button.webContents.executeJavaScript(`launcher.pointer('down',${x+20},${y+10});
        launcher.pointer('move',${x+20},${y+90});
        launcher.pointer('up',${x+20},${y+90})`);
      await until(()=>!disk().launcherDock && button.getBounds().height===48 && button.getBounds().y===y+80,'undock by dragging down');
      assert.ok(buttonVisible && !focused);
      console.log('PASS restart docked, pull down to detach');
      await button.webContents.executeJavaScript('launcher.pointer("down",100,120);launcher.pointer("up",102,121)');
      await until(()=>focused && !buttonVisible,'foreground on single tap');
      console.log('PASS new process restored placement, pin, theme, navigation, card scale, launcher position and shortcut-only choice');
    }
    assert.ok(visible);
    app.prependOnceListener('window-all-closed',()=>{
      clearTimeout(deadline);
      if (BrowserWindow.getAllWindows().length!==0) return app.exit(3);
      console.log('PASS last window closed, no helper window left running');
    });
    owner.close();
  }
  require('../src/main.cjs');
}
