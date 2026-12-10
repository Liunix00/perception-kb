
// 应用外壳：欢迎页与主界面、事件订阅、全局快捷键。

import { useEffect } from 'react';
import { isEditingText, kb } from './api';
import { Canvas } from './components/Canvas';
import { Toasts } from './components/Common';
import { Dialogs } from './components/Dialogs';
import { HealthPanel } from './components/HealthPanel';
import { NodeMenu } from './components/NodeMenu';
import { ResourcePanel } from './components/ResourcePanel';
import { SearchPanel } from './components/SearchPanel';
import { TopBar } from './components/TopBar';
import { TrashDrawer } from './components/TrashDrawer';
import { Welcome } from './components/Welcome';
import { useKb } from './store';

/** 应用菜单触发的动作。 */
function handleMenuAction(action: string): void {
  const s = useKb.getState();
  switch (action) {
    case 'new-library':
      void s.newLibrary();
      break;
    case 'open-library':
      void s.openLibrary();
      break;
    case 'refresh':
      void s.refresh();
      break;
    case 'overview':
      s.goOverview();
      break;
    case 'up':
      s.goUp();
      break;
    case 'search':
      s.setSearchOpen(true);
      break;
    case 'trash':
      s.setTrashOpen(!s.trashOpen);
      break;
    case 'undo':
      if (isEditingText()) document.execCommand('undo');
      else void s.undo();
      break;
    case 'redo':
      if (isEditingText()) document.execCommand('redo');
      else void s.redo();
      break;
    default:
      break;
  }
}

function DragGhost() {
  const drag = useKb((s) => s.drag);
  if (!drag) return null;
  const reason = drag.drop.kind === 'invalid' ? drag.drop.reason : '';
  return (
    <div className={'drag-ghost' + (reason ? ' invalid' : '')} style={{ left: drag.clientX + 14, top: drag.clientY + 14 }} data-testid="drag-ghost">
      <strong>{drag.title}</strong>
      <span>
        {drag.count} 个主题{drag.folderCount ? ' · ' + drag.folderCount + ' 个资料目录' : ''}
      </span>
      {reason && <span className="ghost-reason">{reason}</span>}
    </div>
  );
}

export function App() {
  const phase = useKb((s) => s.phase);
  const recoveryNote = useKb((s) => s.recoveryNote);

  useEffect(() => {
    void useKb.getState().boot();
    const offChanged = kb.onChanged(({ snapshot }) => useKb.getState().applySnapshot(snapshot));
    const offError = kb.onError(({ message }) => useKb.getState().toast('error', message));
    const offMenu = kb.onMenu((action) => handleMenuAction(action));
    return () => {
      offChanged();
      offError();
      offMenu();
    };
  }, []);

  useEffect(() => {
    if (!recoveryNote) return;
    useKb.getState().toast('info', recoveryNote);
    useKb.setState({ recoveryNote: null });
  }, [recoveryNote]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return;
      if (!e.ctrlKey && !e.metaKey) return;
      const s = useKb.getState();
      if (s.phase !== 'library') return;
      const k = e.key.toLowerCase();
      if (k === 'z') {
        // 文字输入框里先按文本编辑器的规则撤销。
        if (isEditingText()) return;
        e.preventDefault();
        if (e.shiftKey) void s.redo();
        else void s.undo();
      } else if (k === 'y') {
        if (isEditingText()) return;
        e.preventDefault();
        void s.redo();
      } else if (k === 'f') {
        e.preventDefault();
        s.setSearchOpen(true);
      } else if (k === 'home') {
        e.preventDefault();
        s.goOverview();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        s.goUp();
      } else if (k === 'r') {
        e.preventDefault();
        void s.refresh();
      } else if (k === 't' && e.shiftKey) {
        e.preventDefault();
        s.setTrashOpen(!s.trashOpen);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (phase === 'boot') return <div className="boot">正在启动…</div>;
  if (phase === 'welcome') {
    return (
      <>
        <Welcome />
        <Toasts />
      </>
    );
  }
  return (
    <div className="app" data-testid="app">
      <TopBar />
      <div className="body">
        <TrashDrawer />
        <Canvas />
        <ResourcePanel />
      </div>
      <SearchPanel />
      <HealthPanel />
      <Dialogs />
      <NodeMenu />
      <Toasts />
      <DragGhost />
    </div>
  );
}
