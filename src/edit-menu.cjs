'use strict';

// Native edit commands act on the focused text control in the originating
// window. The renderer never needs clipboard access or a copy of its contents.
const open = new WeakSet();
function attachEditMenu(win, Menu, validPage, afterClose) {
  const wc=win.webContents;
  wc.on('context-menu',(event,params)=>{
    if (!params.isEditable || wc.isDestroyed() || wc.getURL()!==validPage) return;
    event.preventDefault();
    const flags=params.editFlags;
    const item=(id,label,accelerator,enabled)=>({
      id, label, enabled:!!enabled, registerAccelerator:false,
      ...(accelerator?{accelerator}:{}),
      click:()=>{
        if(enabled&&!wc.isDestroyed()&&wc.getURL()===validPage)wc[id]();
      }
    });
    const menu=Menu.buildFromTemplate([
      item('undo','撤销','CmdOrCtrl+Z',flags.canUndo),
      item('redo','重做',process.platform==='darwin'?'Cmd+Shift+Z':'Ctrl+Y',flags.canRedo),
      {type:'separator'},
      item('cut','剪切','CmdOrCtrl+X',flags.canCut),
      item('copy','复制','CmdOrCtrl+C',flags.canCopy),
      item('paste','粘贴','CmdOrCtrl+V',flags.canPaste),
      item('delete','删除',null,flags.canDelete),
      {type:'separator'},
      item('selectAll','全选','CmdOrCtrl+A',flags.canSelectAll)
    ]);
    open.add(win);
    menu.popup({window:win,x:params.x,y:params.y,sourceType:params.menuSourceType,
      frame:params.frame||undefined,callback:()=>{open.delete(win);afterClose()}});
  });
}
module.exports={attachEditMenu,hasEditMenu:win=>open.has(win)};
