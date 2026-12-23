'use strict';
const fs=require('node:fs'),path=require('node:path'),{PNG}=require('pngjs');
const root=path.resolve(__dirname,'..'), build=path.join(root,'build'),ui=path.join(root,'src','ui');
fs.mkdirSync(build,{recursive:true});fs.mkdirSync(ui,{recursive:true});
for(const [src,dest] of [['dist/umd/lucide.min.js','icons.js'],['LICENSE','icons.LICENSE']])fs.copyFileSync(path.join(root,'node_modules','lucide',src),path.join(ui,dest));
function icon(n){
 const w=new PNG({width:n,height:n}); const inside=(x,y,a,b,l,h,r)=>Math.hypot(Math.max(0,Math.abs(x-a-l/2)-(l/2-r)),Math.max(0,Math.abs(y-b-h/2)-(h/2-r)))<=r;
 for(let i=0;i<n*n;i++){
 let sums=[0,0,0,0];for(let k=0;k<16;k++){
 let x=((i%n)+(k%4+.5)/4)*256/n,y=(Math.floor(i/n)+(Math.floor(k/4)+.5)/4)*256/n;
 if(!inside(x,y,6,6,244,244,54))continue;
 let t=y/256,u=x/256, col=[46-39*t+25*u,181-105*t+7*u,254-10*t];
 if(inside(x,y,48,56,147,124,19))col=[141,217,255];
 if(inside(x,y,57,66,147,124,19))col=[190,235,255];
 if(inside(x,y,66,76,147,124,19))col=[250,253,255];
 if(inside(x,y,77,87,125,102,11)){
 col=[96-44*t,186-74*t,253];
 if(Math.hypot(x-166,y-113)<12)col=[255,238,179];
 if(y>132+Math.abs(x-115)*.88)col=[170,232,242];
 if(y>139+Math.abs(x-163)*.80)col=[14,101,209];
 if(y>169+Math.sin(x/27)*9)col=[25,76,173];
 }sums[3]++;col.forEach((v,j)=>sums[j]+=v);
 }
 for(let j=0;j<3;j++)w.data[i*4+j]=Math.round(sums[j]/(sums[3]||1));w.data[i*4+3]=Math.round(255*sums[3]/16)
 }return PNG.sync.write(w)
}
const sizes=[16,24,32,48,64,128,256],images=sizes.map(icon),hdr=Buffer.alloc(6+16*sizes.length);
hdr.writeUInt16LE(1,2);hdr.writeUInt16LE(sizes.length,4);let off=hdr.length;
images.forEach((im,i)=>{let o=6+i*16;hdr[o]=hdr[o+1]=sizes[i]&255;hdr.writeUInt16LE(1,o+4);hdr.writeUInt16LE(32,o+6);hdr.writeUInt32LE(im.length,o+8);hdr.writeUInt32LE(off,o+12);off+=im.length});
fs.writeFileSync(path.join(build,'icon.ico'),Buffer.concat([hdr,...images]));fs.writeFileSync(path.join(ui,'icon.png'),images.at(-1));
