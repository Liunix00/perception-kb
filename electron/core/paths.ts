
import path from 'node:path';

// Windows 文件名禁用字符与控制字符。'/' 与 '\' 统一换成 '-'（AR/VR → AR-VR）。
const INVALID_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_SHORT_TITLE = 60;

/** 把相对路径统一成数据文件使用的 '/' 分隔形式。 */
export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

/** 把数据文件中的相对路径还原成当前系统的形式。 */
export function fromPosix(p: string): string {
  return p.split('/').join(path.sep);
}

/** 生成适合 Windows 与 macOS 的目录短标题。 */
export function sanitizeShortTitle(title: string): string {
  let s = String(title ?? '')
    .normalize('NFC')
    .replace(INVALID_CHARS, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (Array.from(s).length > MAX_SHORT_TITLE) {
    s = Array.from(s).slice(0, MAX_SHORT_TITLE).join('').replace(/[. ]+$/g, '');
  }
  if (!s) s = '未命名';
  if (RESERVED.test(s)) s = '_' + s;
  return s;
}

/** 主题目录名：永久 ID + 创建时的短标题。 */
export function folderNameFor(id: string, title: string): string {
  return id + '__' + sanitizeShortTitle(title);
}

/** 从目录名解析 ID 前缀；目录名恰为 ID 时也认。 */
export function parseFolderName(name: string): { id: string; title: string } | null {
  const i = name.indexOf('__');
  if (i > 0) return { id: name.slice(0, i), title: name.slice(i + 2) };
  if (/^n-[0-9a-z]+$/i.test(name)) return { id: name, title: '' };
  return null;
}

/** child 是否位于 parent 之内（含相等）。 */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/** 相对路径是否不含越界（无 '..'、非绝对路径）。 */
export function isSafeRelPath(rel: string): boolean {
  if (!rel || rel.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(rel)) return false;
  const parts = rel.split(/[\\/]+/);
  return parts.every((p) => p !== '' && p !== '.' && p !== '..');
}

// 预览地址 kbfile://kb/… 与绝对路径之间的换算。放在这里而不是协议模块里，是为了不依赖 Electron 也能测试。
// 主机名固定为 kb，路径各段分别编码；Windows 的盘符按路径段处理，网络共享用首段 __unc__ 标记。
const UNC_MARK = '__unc__';

/** 把绝对路径编码成 kbfile://kb/… 形式。 */
export function previewUrl(abs: string): string {
  const unc = process.platform === 'win32' && abs.startsWith('\\\\');
  const segments = abs.split(/[\\/]/).filter((s) => s.length > 0);
  return 'kbfile://kb/' + (unc ? [UNC_MARK, ...segments] : segments).map(encodeURIComponent).join('/');
}

/** previewUrl 的逆运算：把 kbfile://kb/… 还原成文件系统可用的路径。 */
export function pathFromPreviewUrl(url: string): string {
  const segments = new URL(url).pathname
    .split('/')
    .filter((s) => s.length > 0)
    .map(decodeURIComponent);
  if (process.platform === 'win32' && segments[0] === UNC_MARK) return '\\\\' + segments.slice(1).join('\\');
  const joined = segments.join('/');
  return /^[a-zA-Z]:/.test(joined) ? joined : '/' + joined;
}

/** 去掉扩展名，用于生成默认资料标题。 */
export function stripExtension(name: string): string {
  const i = name.lastIndexOf('.');
  if (i <= 0) return name;
  return name.slice(0, i);
}

/** 同名冲突时给出不覆盖的备用名称：name (2).ext */
export function withCopySuffix(name: string, n: number): string {
  const i = name.lastIndexOf('.');
  if (i <= 0) return name + ' (' + n + ')';
  return name.slice(0, i) + ' (' + n + ')' + name.slice(i);
}
