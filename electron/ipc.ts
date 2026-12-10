
// IPC：界面通过 preload 暴露的 window.kb 调用这里的处理函数。
// 统一返回 { ok, data } 或 { ok, error }，错误信息直接面向用户。

import path from 'node:path';
import { dialog, ipcMain, shell, type BrowserWindow, type OpenDialogOptions } from 'electron';
import { Session } from './core/session';
import { isLibraryDir, TOPICS_DIR } from './core/library';
import { previewUrl } from './core/paths';
import type { RecentStore } from './recent';

export interface IpcContext {
  session: Session;
  recent: RecentStore;
  getWindow: () => BrowserWindow | null;
}

type Handler = (...args: any[]) => unknown;

export function registerIpc(ctx: IpcContext): void {
  const { session, recent } = ctx;

  const handle = (channel: string, fn: Handler) => {
    ipcMain.handle(channel, async (_event, ...args: unknown[]) => {
      try {
        return { ok: true, data: await fn(...args) };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message || '操作失败' };
      }
    });
  };

  const send = (channel: string, payload: unknown) => {
    const win = ctx.getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  };

  session.on('changed', (info: { reason: string }) => {
    if (!session.isOpen) return;
    try {
      send('kb:changed', { reason: info.reason, snapshot: session.snapshot() });
    } catch (err) {
      send('kb:error', { message: (err as Error).message });
    }
  });
  session.on('error', (err: unknown) => {
    send('kb:error', { message: err instanceof Error ? err.message : String(err) });
  });

  const openAndRemember = (dir: string) => {
    const snapshot = session.open(dir);
    const rootNode = snapshot.nodes.find((n) => n.id === snapshot.rootNodeId);
    recent.touch(snapshot.rootDir, rootNode?.title ?? path.basename(snapshot.rootDir));
    return {
      snapshot,
      view: session.loadView(),
      recoveryNote: session.recoveryNote,
    };
  };

  // ---------- 库的打开与新建 ----------

  handle('kb:pickNewLibraryDir', async () => {
    const win = ctx.getWindow();
    const res = win
      ? await dialog.showOpenDialog(win, { title: '选择新知识库的目录（须为空目录）', properties: ['createDirectory', 'openDirectory'] })
      : await dialog.showOpenDialog({ title: '选择新知识库的目录（须为空目录）', properties: ['createDirectory', 'openDirectory'] });
    return res.canceled ? null : res.filePaths[0];
  });

  handle('kb:pickOpenLibraryDir', async () => {
    const win = ctx.getWindow();
    const res = win
      ? await dialog.showOpenDialog(win, { title: '选择知识库目录（其中应包含 map.json）', properties: ['openDirectory'] })
      : await dialog.showOpenDialog({ title: '选择知识库目录（其中应包含 map.json）', properties: ['openDirectory'] });
    if (res.canceled) return null;
    const dir = res.filePaths[0];
    if (!isLibraryDir(dir)) throw new Error('该目录不是知识库（缺少 map.json）');
    return dir;
  });

  handle('kb:createLibrary', (dir: string, rootTitle?: string) => {
    if (!dir) throw new Error('未选择目录');
    session.create(dir, { rootTitle });
    return openAndRemember(dir);
  });

  handle('kb:openLibrary', (dir: string) => {
    if (!dir) throw new Error('未选择目录');
    return openAndRemember(dir);
  });

  handle('kb:closeLibrary', () => {
    session.close();
    return true;
  });

  handle('kb:snapshot', () => session.snapshot());
  handle('kb:recentLibraries', () => recent.list());
  handle('kb:forgetRecent', (dir: string) => recent.remove(dir));

  // ---------- 主题 ----------

  handle('kb:addNode', (input) => session.addNode(input));
  handle('kb:updateNode', (id: string, patch) => session.updateNode(id, patch));
  handle('kb:convertToFolder', (id: string) => session.convertToFolder(id));
  handle('kb:move', (id: string, target) => session.move(id, target));
  handle('kb:trash', (id: string) => session.trash(id));
  handle('kb:restore', (trashId: string, target) => session.restore(trashId, target));
  handle('kb:addLink', (id: string, link) => session.addLink(id, link));
  handle('kb:removeLink', (id: string, index: number) => session.removeLink(id, index));

  // ---------- 资料 ----------

  handle('kb:pickFiles', async (topicId: string) => {
    const dir = session.lib?.topicDir(topicId) ?? undefined;
    const win = ctx.getWindow();
    const options: OpenDialogOptions = { title: '选择要加入的资料', properties: ['openFile', 'multiSelections'], defaultPath: dir };
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return res.canceled ? [] : res.filePaths;
  });

  handle('kb:pickFolder', async (title?: string) => {
    const win = ctx.getWindow();
    const options: OpenDialogOptions = { title: title ?? '选择文件夹', properties: ['openDirectory'] };
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return res.canceled ? null : res.filePaths[0];
  });

  /** 在库的 topics/ 下选一个目录，用于重新定位。返回相对库根的路径。 */
  handle('kb:pickTopicFolder', async () => {
    const lib = session.lib;
    if (!lib) throw new Error('尚未打开知识库');
    const topicsAbs = path.join(lib.rootDir, TOPICS_DIR);
    const win = ctx.getWindow();
    const options: OpenDialogOptions = { title: '选择 topics/ 下的目录', properties: ['openDirectory'], defaultPath: topicsAbs };
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (res.canceled) return null;
    const picked = path.resolve(res.filePaths[0]);
    const rel = path.relative(topicsAbs, picked);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
      throw new Error('请选择 topics/ 目录下的一个子目录');
    }
    return TOPICS_DIR + '/' + rel.split(path.sep).join('/');
  });

  handle('kb:addResources', (topicId: string, input) => session.addResources(topicId, input));
  handle('kb:updateItem', (topicId: string, itemId: string, patch) => session.updateItem(topicId, itemId, patch));
  handle('kb:removeItem', (topicId: string, itemId: string) => session.removeItem(topicId, itemId));
  handle('kb:registerItem', (topicId: string, input) => session.registerItem(topicId, input));
  handle('kb:addReference', (topicId: string, targetItemId: string) => session.addReference(topicId, targetItemId));
  handle('kb:addExternal', (topicId: string, input) => session.addExternal(topicId, input));
  handle('kb:relink', (topicId: string, itemId: string, candidateRel: string) => session.relink(topicId, itemId, candidateRel));
  handle('kb:candidates', (topicId: string, itemId: string) => session.candidates(topicId, itemId));
  handle('kb:listTree', (topicId: string, itemId: string, subPath: string) => session.listTree(topicId, itemId, subPath));
  handle('kb:refresh', () => {
    session.refresh();
    return true;
  });

  // ---------- 撤销与重做 ----------

  handle('kb:undo', () => session.undo());
  handle('kb:redo', () => session.redo());
  handle('kb:clearHistory', () => {
    session.clearHistory();
    return true;
  });

  // ---------- 回收站 ----------

  handle('kb:purgePreview', (trashId: string) => session.purgePreview(trashId));
  handle('kb:purge', (trashId: string) => session.purge(trashId));

  // ---------- 修复 ----------

  handle('kb:resolveFolder', (nodeId: string, relDir: string) => {
    session.resolveFolder(nodeId, relDir);
    return true;
  });
  handle('kb:createMissingFolder', (nodeId: string) => {
    session.createMissingFolder(nodeId);
    return true;
  });
  handle('kb:repairTrashManifest', (nodeId: string) => {
    session.repairTrashManifest(nodeId);
    return true;
  });

  // ---------- 系统集成 ----------

  handle('kb:reveal', (abs: string) => {
    if (!session.isAllowedPath(abs)) throw new Error('只能显示库内或已登记的资料');
    shell.showItemInFolder(path.resolve(abs));
    return true;
  });

  handle('kb:openPath', async (abs: string) => {
    if (!session.isAllowedPath(abs)) throw new Error('只能打开库内或已登记的资料');
    const err = await shell.openPath(path.resolve(abs));
    if (err) throw new Error('无法用系统默认程序打开：' + err);
    return true;
  });

  handle('kb:openExternal', async (url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('只能打开 http 或 https 链接');
    await shell.openExternal(url);
    return true;
  });

  handle('kb:previewUrl', (abs: string) => {
    if (!session.isAllowedPath(abs)) throw new Error('只能预览库内或已登记的资料');
    return previewUrl(path.resolve(abs));
  });

  handle('kb:loadView', () => ({ view: session.loadView(), recoveryNote: session.recoveryNote }));

  handle('kb:saveView', (view: unknown) => {
    session.saveView(view);
    return true;
  });

  handle('kb:platform', () => process.platform);
}
