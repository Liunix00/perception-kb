
// 渲染进程只能通过这里暴露的 window.kb 访问主进程。

import { contextBridge, ipcRenderer, webUtils } from 'electron';

async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res || res.ok !== true) throw new Error(res?.error ?? '操作失败');
  return res.data;
}

const api = {
  // 库
  pickNewLibraryDir: () => invoke('kb:pickNewLibraryDir'),
  pickOpenLibraryDir: () => invoke('kb:pickOpenLibraryDir'),
  createLibrary: (dir: string, rootTitle?: string) => invoke('kb:createLibrary', dir, rootTitle),
  openLibrary: (dir: string) => invoke('kb:openLibrary', dir),
  closeLibrary: () => invoke('kb:closeLibrary'),
  getSnapshot: () => invoke('kb:snapshot'),
  recentLibraries: () => invoke('kb:recentLibraries'),
  forgetRecent: (dir: string) => invoke('kb:forgetRecent', dir),

  // 主题
  addNode: (input: unknown) => invoke('kb:addNode', input),
  updateNode: (id: string, patch: unknown) => invoke('kb:updateNode', id, patch),
  convertToFolder: (id: string) => invoke('kb:convertToFolder', id),
  move: (id: string, target: unknown) => invoke('kb:move', id, target),
  trash: (id: string) => invoke('kb:trash', id),
  restore: (trashId: string, target: unknown) => invoke('kb:restore', trashId, target),
  addLink: (id: string, link: unknown) => invoke('kb:addLink', id, link),
  removeLink: (id: string, index: number) => invoke('kb:removeLink', id, index),

  // 资料
  pickFiles: (topicId: string) => invoke('kb:pickFiles', topicId),
  pickFolder: (title?: string) => invoke('kb:pickFolder', title),
  pickTopicFolder: () => invoke('kb:pickTopicFolder'),
  addResources: (topicId: string, input: unknown) => invoke('kb:addResources', topicId, input),
  updateItem: (topicId: string, itemId: string, patch: unknown) => invoke('kb:updateItem', topicId, itemId, patch),
  removeItem: (topicId: string, itemId: string) => invoke('kb:removeItem', topicId, itemId),
  registerItem: (topicId: string, input: unknown) => invoke('kb:registerItem', topicId, input),
  addReference: (topicId: string, targetItemId: string) => invoke('kb:addReference', topicId, targetItemId),
  addExternal: (topicId: string, input: unknown) => invoke('kb:addExternal', topicId, input),
  relink: (topicId: string, itemId: string, candidateRel: string) => invoke('kb:relink', topicId, itemId, candidateRel),
  candidates: (topicId: string, itemId: string) => invoke('kb:candidates', topicId, itemId),
  listTree: (topicId: string, itemId: string, subPath: string) => invoke('kb:listTree', topicId, itemId, subPath),
  refresh: () => invoke('kb:refresh'),

  // 撤销与重做
  undo: () => invoke('kb:undo'),
  redo: () => invoke('kb:redo'),
  clearHistory: () => invoke('kb:clearHistory'),

  // 回收站
  purgePreview: (trashId: string) => invoke('kb:purgePreview', trashId),
  purge: (trashId: string) => invoke('kb:purge', trashId),

  // 修复
  resolveFolder: (nodeId: string, relDir: string) => invoke('kb:resolveFolder', nodeId, relDir),
  createMissingFolder: (nodeId: string) => invoke('kb:createMissingFolder', nodeId),
  repairTrashManifest: (nodeId: string) => invoke('kb:repairTrashManifest', nodeId),

  // 系统集成
  reveal: (abs: string) => invoke('kb:reveal', abs),
  openPath: (abs: string) => invoke('kb:openPath', abs),
  openExternal: (url: string) => invoke('kb:openExternal', url),
  previewUrl: (abs: string) => invoke('kb:previewUrl', abs),
  loadView: () => invoke('kb:loadView'),
  saveView: (view: unknown) => invoke('kb:saveView', view),
  platform: () => invoke('kb:platform'),
  pathForFile: (file: File) => webUtils.getPathForFile(file),

  // 事件
  onChanged: (cb: (payload: { reason: string; snapshot: any }) => void) => {
    const listener = (_e: unknown, payload: { reason: string; snapshot: any }) => cb(payload);
    ipcRenderer.on('kb:changed', listener);
    return () => ipcRenderer.removeListener('kb:changed', listener);
  },
  onError: (cb: (payload: { message: string }) => void) => {
    const listener = (_e: unknown, payload: { message: string }) => cb(payload);
    ipcRenderer.on('kb:error', listener);
    return () => ipcRenderer.removeListener('kb:error', listener);
  },
  onMenu: (cb: (action: string) => void) => {
    const listener = (_e: unknown, action: string) => cb(action);
    ipcRenderer.on('kb:menu', listener);
    return () => ipcRenderer.removeListener('kb:menu', listener);
  },
};

export type KbApi = typeof api;

contextBridge.exposeInMainWorld('kb', api);
