
// 顶部导航：当前中心的完整路径、全库层级、上一级、回到总览、搜索、回收站、撤销重做、库体检。

import { chainOf } from '../model';
import { useKb } from '../store';
import { Icon } from './icons';

function baseName(dir: string): string {
  const parts = dir.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? dir;
}

export function TopBar() {
  const index = useKb((s) => s.index);
  const snapshot = useKb((s) => s.snapshot);
  const focusId = useKb((s) => s.focusId);
  const trashOpen = useKb((s) => s.trashOpen);
  if (!index || !snapshot || !focusId) return null;
  const focus = index.byId.get(focusId);
  if (!focus) return null;
  const s = useKb.getState();
  const branch = index.branch.get(focusId);
  const chain = chainOf(index, focusId);
  const parentId = index.parent.get(focusId);
  const canUp = parentId !== undefined && index.branch.get(parentId)?.kind !== 'trash';
  const level = index.level.get(focusId);
  const problems = snapshot.problems.filter((p) => p.severity !== 'info').length;
  const h = snapshot.history;
  const isRoot = focusId === snapshot.rootNodeId;

  return (
    <header className="topbar" data-testid="topbar">
      <div className="tb-left">
        <button className="icon-btn" title={'关闭知识库并返回欢迎页（' + snapshot.rootDir + '）'} onClick={() => void s.closeLibrary()} data-testid="btn-close-library">
          <Icon name="library" size={18} />
        </button>
        <button className="tb-btn" disabled={isRoot} onClick={() => s.goOverview()} title="回到总览（Ctrl+Home）" data-testid="btn-overview">
          <Icon name="home" /> 回到总览
        </button>
        <button className="tb-btn" disabled={!canUp} onClick={() => s.goUp()} title="上一级（Ctrl+↑）" data-testid="btn-up">
          <Icon name="up" /> 上一级
        </button>
        <nav className="crumbs" aria-label="当前中心的路径">
          {branch?.kind === 'free' && <span className="crumb free">未挂接</span>}
          {chain.map((id, i) => {
            const n = index.byId.get(id);
            const last = i === chain.length - 1;
            return (
              <span key={id} className="crumb-wrap">
                {(i > 0 || branch?.kind === 'free') && <Icon name="chevronRight" size={14} className="crumb-sep" />}
                <button className={'crumb' + (last ? ' current' : '')} disabled={last} onClick={() => s.focus(id)} data-testid="crumb" data-node-id={id}>
                  {n?.title ?? id}
                </button>
              </span>
            );
          })}
        </nav>
        <span className="level" data-testid="level-badge">
          {level !== undefined ? '第 ' + level + ' 级' : '未挂接'}
        </span>
      </div>
      <div className="tb-right">
        <span className="lib-name" title={snapshot.rootDir}>
          {baseName(snapshot.rootDir)}
        </span>
        <button className="tb-btn" onClick={() => s.setSearchOpen(true)} title="搜索（Ctrl+F）" data-testid="btn-search">
          <Icon name="search" /> 搜索
        </button>
        <button className={'tb-btn' + (trashOpen ? ' active' : '')} onClick={() => s.setTrashOpen(!trashOpen)} title="回收站（Ctrl+Shift+T）" data-testid="btn-trash">
          <Icon name="trash" /> 回收站
          {snapshot.trash.length > 0 && <span className="pill">{snapshot.trash.length}</span>}
        </button>
        <span className="tb-sep" />
        <button className="tb-btn" disabled={!h.canUndo} onClick={() => void s.undo()} title={h.canUndo ? '撤销：' + h.undoLabel + '（Ctrl+Z）' : '没有可撤销的操作'} data-testid="btn-undo">
          <Icon name="undo" /> 撤销
        </button>
        <button className="tb-btn" disabled={!h.canRedo} onClick={() => void s.redo()} title={h.canRedo ? '重做：' + h.redoLabel + '（Ctrl+Shift+Z）' : '没有可重做的操作'} data-testid="btn-redo">
          <Icon name="redo" /> 重做
        </button>
        <span className="tb-sep" />
        <button className={'tb-btn' + (problems ? ' warn' : '')} onClick={() => s.setHealthOpen(true)} title="库体检" data-testid="btn-health">
          <Icon name="warning" /> 体检
          {problems > 0 && <span className="pill warn">{problems}</span>}
        </button>
      </div>
    </header>
  );
}
