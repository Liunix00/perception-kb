// 生成应用图标：build/icon.svg → build/icon.png、build/icon.icns（macOS）、build/icon.ico（Windows）。
//
// 用法：npm run icons（等价于 electron scripts/make-icons.mjs）。
// 产物已随仓库提交，平时不需要重新生成；改图标时改 build/icon.svg 再跑一次。
// icns 需要 macOS 自带的 iconutil；在其他平台上只生成 png 与 ico。
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = path.join(ROOT, 'build');
const SVG_PATH = path.join(BUILD, 'icon.svg');

/** macOS iconset 需要的尺寸（16@2x=32、32@2x=64 …… 512@2x=1024）。 */
const ICONSET = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
];

/** Windows 图标需要的尺寸。 */
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const ALL_SIZES = [...new Set([...ICONSET.map(([, size]) => size), ...ICO_SIZES])].sort((a, b) => a - b);

// 在页面里把 SVG 画到各尺寸的画布上，再取回 PNG 与原始像素。
// 像素用 getImageData 读取（RGBA、非预乘），通道顺序不依赖平台。
const RENDER = `(async (svgText, sizes) => {
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText);
  await img.decode();
  const out = {};
  for (const size of sizes) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(img, 0, 0, size, size);
    const rgba = ctx.getImageData(0, 0, size, size).data;
    let bin = '';
    for (let i = 0; i < rgba.length; i += 0x8000) bin += String.fromCharCode.apply(null, rgba.subarray(i, i + 0x8000));
    out[size] = { png: canvas.toDataURL('image/png').split(',')[1], rgba: btoa(bin) };
  }
  return out;
})`;

async function renderAll() {
  const svgText = fs.readFileSync(SVG_PATH, 'utf8');
  const win = new BrowserWindow({ show: false, width: 256, height: 256, webPreferences: { offscreen: true } });
  try {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><meta charset="utf-8"><title>icon</title>'));
    const code = RENDER + '(' + JSON.stringify(svgText) + ',' + JSON.stringify(ALL_SIZES) + ')';
    return await win.webContents.executeJavaScript(code, true);
  } finally {
    win.destroy();
  }
}

/** 32 位 DIB（ICO 的传统条目格式）：自下而上的 BGRA 像素 + 1 位透明掩码。 */
function dib(size, rgba) {
  const rowSize = size * 4;
  const xorSize = rowSize * size;
  const andRow = Math.ceil(size / 32) * 4;
  const andSize = andRow * size;
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(size, 4); // biWidth
  header.writeInt32LE(size * 2, 8); // biHeight：XOR 与 AND 两部分之和
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // biCompression = BI_RGB
  header.writeUInt32LE(xorSize + andSize, 20); // biSizeImage
  const xor = Buffer.alloc(xorSize);
  const and = Buffer.alloc(andSize);
  for (let y = 0; y < size; y++) {
    const src = (size - 1 - y) * size * 4; // 源图自上而下，输出自下而上
    for (let x = 0; x < size; x++) {
      const s = src + x * 4;
      const d = y * rowSize + x * 4;
      xor[d] = rgba[s + 2];
      xor[d + 1] = rgba[s + 1];
      xor[d + 2] = rgba[s];
      xor[d + 3] = rgba[s + 3];
      if (rgba[s + 3] === 0) and[y * andRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([header, xor, and]);
}

/** 把若干尺寸拼成 ICO 容器。256 用 PNG 条目，其余用 DIB 条目。 */
function buildIco(rendered) {
  const entries = ICO_SIZES.map((size) => {
    const png = Buffer.from(rendered[size].png, 'base64');
    return size >= 256 ? { size, data: png } : { size, data: dib(size, Buffer.from(rendered[size].rgba, 'base64')) };
  });
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // 保留
  header.writeUInt16LE(1, 2); // 类型：图标
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = header.length + dir.length;
  entries.forEach((entry, i) => {
    const o = i * 16;
    const dim = entry.size >= 256 ? 0 : entry.size; // 0 表示 256
    dir.writeUInt8(dim, o);
    dir.writeUInt8(dim, o + 1);
    dir.writeUInt8(0, o + 2); // 调色板颜色数
    dir.writeUInt8(0, o + 3); // 保留
    dir.writeUInt16LE(1, o + 4); // 颜色平面
    dir.writeUInt16LE(32, o + 6); // 每像素位数
    dir.writeUInt32LE(entry.data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += entry.data.length;
  });
  return Buffer.concat([header, dir, ...entries.map((entry) => entry.data)]);
}

async function main() {
  await app.whenReady();
  fs.mkdirSync(BUILD, { recursive: true });
  const rendered = await renderAll();

  fs.writeFileSync(path.join(BUILD, 'icon.png'), Buffer.from(rendered[1024].png, 'base64'));
  fs.writeFileSync(path.join(BUILD, 'icon.ico'), buildIco(rendered));
  // 记录源文件指纹：打包脚本据此判断 icon.svg 是否改过、要不要重新生成图标。
  const sha = crypto.createHash('sha256').update(fs.readFileSync(SVG_PATH)).digest('hex');
  fs.writeFileSync(path.join(BUILD, 'icon.svg.sha256'), sha + '  icon.svg\n');
  console.log('已生成 build/icon.png、build/icon.ico');

  if (process.platform === 'darwin') {
    const iconset = path.join(BUILD, 'icon.iconset');
    fs.rmSync(iconset, { recursive: true, force: true });
    fs.mkdirSync(iconset, { recursive: true });
    for (const [name, size] of ICONSET) fs.writeFileSync(path.join(iconset, name), Buffer.from(rendered[size].png, 'base64'));
    const res = spawnSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(BUILD, 'icon.icns')], { stdio: 'inherit' });
    fs.rmSync(iconset, { recursive: true, force: true });
    if (res.status !== 0) throw new Error('iconutil 失败');
    console.log('已生成 build/icon.icns');
  } else {
    console.log('当前不是 macOS，跳过 icon.icns（仓库里已有一份）');
  }
}

main().then(
  () => app.exit(0),
  (e) => {
    console.error(e);
    app.exit(1);
  },
);
