'use strict';

const makeSet = text => new Set(text.trim().split(/\s+/).filter(Boolean));
const IMAGE_EXTENSIONS = makeSet('png apng jpg jpeg jpe jfif gif webp bmp dib svg svgz exr hdr avif ico cur tif tiff tga pcx ppm pgm pbm pnm qoi jxl jp2 j2k jpf jpx heic heif heics heifs psd psb dng crw cr2 cr3 nef nrw arw srf sr2 rw2 raf orf pef 3fr erf kdc dcr mrw x3f rwl');
const AUDIO_EXTENSIONS = makeSet('wav wave dsf mp3 flac m4a m4b m4p m4r aac adts ogg oga opus spx weba amr awb aiff aif aifc au snd caf wma ape mac mpc mpp tak tta wv ac3 eac3 dts dtshd mka ra mid midi kar');
const VIDEO_EXTENSIONS = makeSet('mp4 m4v mov qt webm mkv mk3d avi wmv asf mpg mpeg mpe m1v m2v ts mts m2ts m2t mxf vob ogv ogm flv f4v 3gp 3g2 3gpp 3gpp2 rm rmvb divx dv mod tod h264 h265 hevc avc braw r3d');
const ALL_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS]);

const MIME_BY_EXT = Object.freeze({
  exr:'image/x-exr', hdr:'image/vnd.radiance', dsf:'audio/x-dsf', png:'image/png', apng:'image/apng', jpg:'image/jpeg', jpeg:'image/jpeg', jpe:'image/jpeg',
  jfif:'image/jpeg', gif:'image/gif', webp:'image/webp', bmp:'image/bmp', dib:'image/bmp',
  svg:'image/svg+xml', svgz:'image/svg+xml', avif:'image/avif', ico:'image/x-icon', cur:'image/x-icon',
  tif:'image/tiff', tiff:'image/tiff', tga:'image/x-tga', pcx:'image/x-pcx',
  ppm:'image/x-portable-pixmap', pgm:'image/x-portable-graymap', pbm:'image/x-portable-bitmap',
  pnm:'image/x-portable-anymap', qoi:'image/qoi', jxl:'image/jxl', jp2:'image/jp2',
  j2k:'image/jp2', jpf:'image/jp2', jpx:'image/jp2',
  heic:'image/heic', heif:'image/heif', heics:'image/heic', heifs:'image/heif',
  psd:'image/vnd.adobe.photoshop', psb:'image/vnd.adobe.photoshop',
  dng:'image/x-adobe-dng', crw:'image/x-canon-crw', cr2:'image/x-canon-cr2', cr3:'image/x-canon-cr3',
  nef:'image/x-nikon-nef', nrw:'image/x-nikon-nef', arw:'image/x-sony-arw', srf:'image/x-sony-srf',
  sr2:'image/x-sony-sr2', rw2:'image/x-panasonic-rw2', raf:'image/x-fuji-raf', orf:'image/x-olympus-orf',
  pef:'image/x-pentax-pef', '3fr':'image/x-hasselblad-3fr', erf:'image/x-epson-erf',
  kdc:'image/x-kodak-kdc', dcr:'image/x-kodak-dcr', mrw:'image/x-minolta-mrw',
  x3f:'image/x-sigma-x3f', rwl:'image/x-leica-rwl',
  wav:'audio/wav', wave:'audio/wav', mp3:'audio/mpeg', flac:'audio/flac', m4a:'audio/mp4',
  m4b:'audio/mp4', m4p:'audio/mp4', m4r:'audio/mp4', aac:'audio/aac', adts:'audio/aac',
  ogg:'audio/ogg', oga:'audio/ogg', opus:'audio/ogg', spx:'audio/ogg', weba:'audio/webm',
  amr:'audio/amr', awb:'audio/amr', aiff:'audio/aiff', aif:'audio/aiff', aifc:'audio/aiff',
  au:'audio/basic', snd:'audio/basic', caf:'audio/x-caf', wma:'audio/x-ms-wma',
  ape:'audio/ape', mac:'audio/ape', mpc:'audio/x-musepack', mpp:'audio/x-musepack',
  tak:'audio/x-tak', tta:'audio/x-tta', wv:'audio/wav', ac3:'audio/ac3', eac3:'audio/eac3',
  dts:'audio/vnd.dts', dtshd:'audio/vnd.dts.hd', mka:'audio/x-matroska',
  ra:'audio/x-pn-realaudio', rm:'application/vnd.rn-realmedia', mid:'audio/midi',
  midi:'audio/midi', kar:'audio/midi',
  mp4:'video/mp4', m4v:'video/mp4', mov:'video/quicktime', qt:'video/quicktime',
  webm:'video/webm', mkv:'video/x-matroska', mk3d:'video/x-matroska',
  avi:'video/x-msvideo', wmv:'video/x-ms-wmv', asf:'video/x-ms-asf', mpg:'video/mpeg',
  mpeg:'video/mpeg', mpe:'video/mpeg', m1v:'video/mpeg', m2v:'video/mpeg',
  ts:'video/mp2t', mts:'video/mp2t', m2ts:'video/mp2t', m2t:'video/mp2t',
  mxf:'application/mxf', vob:'video/dvd', ogv:'video/ogg', ogm:'video/ogg',
  flv:'video/x-flv', f4v:'video/mp4', '3gp':'video/3gpp', '3g2':'video/3gpp2',
  rmvb:'application/vnd.rn-realmedia-vbr', divx:'video/divx', dv:'video/dv',
  mod:'video/mpeg', tod:'video/mpeg', '3gpp':'video/3gpp', '3gpp2':'video/3gpp2',
  h264:'video/h264', h265:'video/h265', hevc:'video/h265', avc:'video/h264',
  braw:'video/x-braw', r3d:'video/x-red-r3d',
});

function extOf(filename) {
  const name = String(filename ?? '').replace(/[\\/]+$/, '');
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}
function classify(filenameOrExt) {
  const input = String(filenameOrExt ?? '');
  const ext = input.includes('/') || input.includes('\\') ? extOf(input) : input.replace(/^\./, '').toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  return null;
}
function isSupported(filenameOrExt) { return classify(filenameOrExt) !== null; }
module.exports = {
  IMAGE_EXTENSIONS, AUDIO_EXTENSIONS, VIDEO_EXTENSIONS, ALL_EXTENSIONS,
  MIME_BY_EXT, extOf, classify, isSupported,
};

