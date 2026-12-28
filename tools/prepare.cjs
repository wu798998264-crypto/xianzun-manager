'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');
const root = path.resolve(__dirname, '..');
const build = path.join(root, 'build');
const ui = path.join(root, 'src', 'ui');

fs.mkdirSync(build, { recursive: true });
for (const [source, file] of [['dist/umd/lucide.min.js', 'icons.js'], ['LICENSE', 'icons.LICENSE']]) {
  fs.copyFileSync(path.join(root, 'node_modules', 'lucide', source), path.join(ui, file));
}

// Keep the original framing and alpha on all Windows scales. Average coverage
// in premultiplied RGBA so pixels outside the artwork cannot tint the edges.
const master = PNG.sync.read(fs.readFileSync(path.join(root, 'artwork', 'icon-master.png')));
if (!master.alpha || master.width !== master.height || master.width < 1024) {
  throw new Error('请使用带透明通道、边长至少 1024 像素的正方形 Logo 母版。');
}
function icon(size) {
  const {width, height, data} = master;
  const side = Math.max(width, height);
  const scale = side / size;
  const out = new PNG({width: size, height: size});
  for (let y = 0; y < size; y++) {
    const y0 = y * scale - (side - height) / 2;
    for (let x = 0; x < size; x++) {
      const x0 = x * scale - (side - width) / 2;
      const channels = [0, 0, 0];
      let alpha = 0;
      for (let j = Math.max(0, Math.floor(y0)); j < Math.min(height, y0 + scale); j++) {
        const dy = Math.min(j + 1, y0 + scale) - Math.max(j, y0);
        for (let i = Math.max(0, Math.floor(x0)); i < Math.min(width, x0 + scale); i++) {
          const offset = (j * width + i) * 4;
          const weight = dy * (Math.min(i + 1, x0 + scale) - Math.max(i, x0)) * data[offset + 3];
          alpha += weight;
          for (let c = 0; c < 3; c++) channels[c] += data[offset + c] * weight;
        }
      }
      const dst = 4 * (y * size + x);
      for (let c = 0; c < 3; c++) out.data[dst + c] = Math.round(channels[c] / (alpha || 1));
      const opacity = Math.round(alpha / scale / scale);
      // Keep the transparent surround clean in native icon caches.
      if (opacity <= 3) out.data.fill(0, dst, dst + 4);
      else out.data[dst + 3] = opacity;
    }
  }
  return PNG.sync.write(out);
}

const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const images = sizes.map(icon);
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
images.forEach((image, i) => {
  const entry = 6 + i * 16;
  header[entry] = header[entry + 1] = sizes[i] & 255;
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(image.length, entry + 8);
  header.writeUInt32LE(offset, entry + 12);
  offset += image.length;
});
fs.writeFileSync(path.join(build, 'icon.ico'), Buffer.concat([header, ...images]));
fs.writeFileSync(path.join(ui, 'icon.png'), images.at(-1));
if (process.argv.includes('--export-logo')) {
  const folder = path.join(build, 'logo');
  fs.mkdirSync(folder, { recursive:true });
  for (const size of [...sizes, 512, 1024]) {
    const image = sizes.includes(size) ? images[sizes.indexOf(size)] : icon(size);
    fs.writeFileSync(path.join(folder,'Zhiji-'+size+'.png'), image);
  }
}
if (process.platform === 'darwin') {
  const iconset = path.join(build, 'icon.iconset');
  fs.mkdirSync(iconset, { recursive: true });
  for (const n of [16, 32, 128, 256, 512]) {
    for (const scale of [1,2]) {
      const name = 'icon_' + n + 'x' + n + (scale === 2 ? '@2x' : '') + '.png';
      fs.writeFileSync(path.join(iconset,name),icon(n*scale));
    }
  }
  require('node:child_process').execFileSync('/usr/bin/iconutil', ['--convert','icns',iconset,'-o',path.join(build,'icon.icns')]);
}
