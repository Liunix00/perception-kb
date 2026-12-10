
import path from 'node:path';
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';
import { Session } from './core/session';
import { isLibraryDir } from './core/library';
import { registerIpc } from './ipc';
import { registerAppProtocol, registerPreviewProtocol, registerSchemes } from './protocols';
import { RecentStore } from './recent';

const isDev = !!process.env.VITE_DEV_SERVER_URL;
const session = new Session();
let mainWindow: BrowserWindow | null = null;

if (process.env.KB_USER_DATA) app.setPath('userData', process.env.KB_USER_DATA);

registerSchemes();

const CSP = [
  "default-src 'self'",
  "img-src 'self' kbfile: data: blob:",
  "media-src kbfile: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "connect-src 'self' kbfile:",
  "object-src 'none'",
  "frame-src 'none'",
].join('; ');

function rendererDir(): string {
  return path.join(app.getAppPath(), 'dist', 'renderer');
}

function libraryFromArgv(argv: string[]): string | null {
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-')) continue;
    if (isLibraryDir(arg)) return arg;
  }
  return null;
}

function buildMenu(): void {
  const send = (action: string) => () => mainWindow?.webContents.send('kb:menu', action);
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? ([
          {
            label: app.name,
            submenu: [
              { role: 'about', label: '关于' + app.name },
              { type: 'separator' },
              { role: 'hide', label: '隐藏' },
              { role: 'hideOthers', label: '隐藏其他' },
              { role: 'unhide', label: '显示全部' },
              { type: 'separator' },
              { role: 'quit', label: '退出' },
            ],
          },
        ] as MenuItemConstructorOptions[])
      : []),
    {
      label: '文件',
      submenu: [
        { label: '新建知识库…', accelerator: 'CmdOrCtrl+N', click: send('new-library') },
        { label: '打开知识库…', accelerator: 'CmdOrCtrl+O', click: send('open-library') },
        { type: 'separator' },
        { label: '刷新磁盘内容', click: send('refresh') },
        { type: 'separator' },
        isMac ? { role: 'close', label: '关闭窗口' } : { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        // 不设加速键：Ctrl+Z / Ctrl+Shift+Z 由界面判断是撤销文字输入还是撤销库内编辑。
        { label: '撤销上一步编辑', click: send('undo') },
        { label: '重做上一步编辑', click: send('redo') },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '回到总览', click: send('overview') },
        { label: '上一级', click: send('up') },
        { type: 'separator' },
        { label: '搜索', click: send('search') },
        { label: '回收站', click: send('trash') },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '窗口',
      submenu: [{ role: 'minimize', label: '最小化' }, { role: 'zoom', label: '缩放' }, ...(isMac ? [{ role: 'front', label: '前置全部窗口' } as MenuItemConstructorOptions] : [])],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    title: '感知面试知识库',
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  // 不允许在应用内打开任意网页；外部链接交给系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void import('electron').then((e) => e.shell.openExternal(url));
    return { action: 'deny' };
  });
  if (isDev) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL as string);
  } else {
    void mainWindow.loadURL('app://kb/index.html');
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    const recent = new RecentStore(app.getPath('userData'));
    registerAppProtocol(rendererDir(), CSP);
    registerPreviewProtocol((abs) => session.isAllowedPath(abs));
    registerIpc({ session, recent, getWindow: () => mainWindow });
    buildMenu();
    createWindow();

    const fromArgv = libraryFromArgv(process.argv);
    if (fromArgv) {
      try {
        session.open(fromArgv);
        recent.touch(fromArgv, path.basename(fromArgv));
      } catch {
        // 打开失败时停在欢迎页，由界面提示
      }
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    session.close();
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    session.close();
  });
}
