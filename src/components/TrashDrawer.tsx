
// 回收站侧栏：按删除操作分块展示；整块可拖回画布；可发起永久删除。

import { drag } from '../drag';
import { subtreeOf } from '../model';
import { useKb } from '../store';
import type { TrashManifest } from '../types';
import { formatTime } from './Common';
import { Icon } from './icons';

export function TrashDrawer() {
  const open = useKb((s) => s.trashOpen);
  const snapshot = useKb((s) => s.snapshot);
  const index = useKb((s) => s.index);
  if (!open || !snapshot || !index) return null;
  const blocks = [...snapshot.trash].sort((a, b) => (a.removedAt < b.removedAt ? 1 : a.removedAt > b.removedAt ? -1 : a.id < b.id ? -1 : 1));
  return (
    <aside className="trash" data-testid="trash-drawer">
      <header>
        <h2>回收站</h2>
        <span className="count">{blocks.length} 块</span>
        <span className="grow" />
        <button className="icon-btn" onClick={() => useKb.getState().setTrashOpen(false)} aria-label="关闭回收站">
          <Icon name="close" />
        </button>
      </header>
      <div className="trash-list">
        {blocks.length === 0 ? (
          <p className="empty">回收站为空</p>
        ) : (
          blocks.map((m) => <TrashBlock key={m.id} manifest={m} />)
        )}
      </div>
      <footer>按住块标题拖到画布上即可取回；拖到空白处先成为自由分支。</footer>
    </aside>
  );
}

function TrashBlock({ manifest }: { manifest: TrashManifest }) {
  const index = useKb((s) => s.index);
  const expanded = useKb((s) => s.trashExpanded);
  const selectedId = useKb((s) => s.selectedId);
  if (!index) return null;
  const rootNode = index.byId.get(manifest.branchRootId);
  if (!rootNode) {
    return (
      <section className="trash-block broken" data-testid="trash-block">
        回收清单 {manifest.id} 指向的分支根不存在，请到“体检”中处理。
      </section>
    );
  }
  const ids = [manifest.branchRootId, ...subtreeOf(index, manifest.branchRootId)];
  const folderCount = ids.filter((id) => index.byId.get(id)?.storageType === 'folder').length;
  const rootOpen = expanded[manifest.branchRootId] !== false;
  const toggle = (id: string): void => useKb.getState().toggleTrashNode(id);

  return (
    <section className="trash-block" data-testid="trash-block" data-trash-id={manifest.id} data-node-id={manifest.branchRootId}>
      <div
        className={'block-head' + (selectedId === manifest.branchRootId ? ' selected' : '')}
        data-testid="trash-block-head"
        title="按住拖到画布上取回；单击查看分支根的资料"
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
          drag.begin({ kind: 'trash', nodeId: manifest.branchRootId, trashId: manifest.id }, e.clientX, e.clientY);
        }}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          useKb.getState().select(manifest.branchRootId);
        }}
      >
        <button className="icon-btn twist" aria-label="展开或收起" onClick={() => toggle(manifest.branchRootId)}>
          <Icon name={rootOpen ? 'chevronDown' : 'chevronRight'} size={14} />
        </button>
        <div className="block-main">
          <div className="block-title">{rootNode.title}</div>
          <div className="block-meta">原位置：{manifest.originalPath.join(' › ') || '—'}</div>
          <div className="block-meta">
            删除于 {formatTime(manifest.removedAt)} · {ids.length} 个主题 · {folderCount} 个资料目录
          </div>
        </div>
        <button className="icon-btn danger" title="永久删除…" aria-label="永久删除" data-testid="purge-open" onClick={() => useKb.getState().setDialog({ kind: 'purge', trashId: manifest.id })}>
          <Icon name="trash" />
        </button>
      </div>
      {rootOpen && (
        <div className="block-tree">
          {(index.children.get(manifest.branchRootId) ?? []).map((id) => (
            <TrashRow key={id} id={id} depth={0} selectedId={selectedId} />
          ))}
        </div>
      )}
    </section>
  );
}

function TrashRow({ id, depth, selectedId }: { id: string; depth: number; selectedId: string | null }) {
  const index = useKb((s) => s.index);
  const expanded = useKb((s) => s.trashExpanded);
  if (!index) return null;
  const node = index.byId.get(id);
  if (!node) return null;
  const kids = index.children.get(id) ?? [];
  const open = expanded[id] === true;
  const count = index.topicItems.get(id)?.total ?? 0;
  return (
    <>
      <div className={'trash-row' + (selectedId === id ? ' selected' : '')} style={{ paddingLeft: 6 + depth * 14 }} data-testid="trash-row" data-node-id={id} onClick={() => useKb.getState().select(id)}>
        {kids.length ? (
          <button
            className="icon-btn twist"
            aria-label="展开或收起"
            onClick={(e) => {
              e.stopPropagation();
              useKb.getState().toggleTrashNode(id);
            }}
          >
            <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} />
          </button>
        ) : (
          <span className="twist-space" />
        )}
        <Icon name={node.storageType === 'folder' ? 'folder' : 'text'} size={14} />
        <span className="row-title">{node.title}</span>
        {count > 0 && <span className="row-count">{count}</span>}
      </div>
      {open && kids.map((k) => <TrashRow key={k} id={k} depth={depth + 1} selectedId={selectedId} />)}
    </>
  );
}
