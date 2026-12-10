
// 渲染进程访问主进程能力的唯一入口。

import type { KbApi } from '../electron/preload';

declare global {
  interface Window {
    kb: KbApi;
  }
}

export const kb: KbApi = window.kb;

export function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message || '操作失败';
  return String(e);
}

/** 当前焦点是否在文字编辑控件里（决定 Ctrl+Z 交给文本编辑器还是库内撤销）。 */
export function isEditingText(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/** 按键是否处于输入法组字过程中（中文选词时的回车、Tab 不应触发建图命令）。 */
export function isComposing(e: { isComposing?: boolean; keyCode?: number; key?: string }): boolean {
  return e.isComposing === true || e.keyCode === 229 || e.key === 'Process';
}
