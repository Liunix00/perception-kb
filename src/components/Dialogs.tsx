
// 弹窗：永久删除确认、同名冲突、外部资源、引用其他主题资料、知识关联、通用确认。

import { useEffect, useMemo, useState } from 'react';
import { errMsg, kb } from '../api';
import { useKb, type DialogState } from '../store';
import { LINK_LABELS, LINK_TYPES, type LinkType, type NodeLink, type PurgePreview, type ResourceItem } from '../types';
import { Modal } from './Common';
import { Icon } from './icons';

export function Dialogs() {
  const dialog = useKb((s) => s.dialog);
  if (!dialog) return null;
  switch (dialog.kind) {
    case 'purge':
      return <PurgeDialog trashId={dialog.trashId} />;
    case 'conflict':
      return <ConflictDialog dialog={dialog} />;
    case 'external':
      return <ExternalDialog topicId={dialog.topicId} />;
    case 'reference':
      return <ReferenceDialog topicId={dialog.topicId} />;
    case 'link':
      return <LinkDialog nodeId={dialog.nodeId} />;
    case 'confirm':
      return <ConfirmDialog dialog={dialog} />;
  }
}

function PurgeDialog({ trashId }: { trashId: string }) {
  const [preview, setPreview] = useState<PurgePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPaths, setShowPaths] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (kb.purgePreview(trashId) as Promise<PurgePreview>)
      .then((p) => {
        if (!cancelled) setPreview(p);
      })
      .catch((e) => {
        if (!cancelled) setError(errMsg(e));
      });
    return () => {
      cancelled = true;
    };
  }, [trashId]);
  const close = (): void => useKb.getState().setDialog(null);
  return (
    <Modal title="永久删除" onClose={close} width={620} testId="purge-dialog">
      {error && <div className="banner error">{error}</div>}
      {!preview && !error && <p className="muted">正在统计清除范围…</p>}
      {preview && (
        <>
          <p className="lead" data-testid="purge-summary">
            将从当前库永久删除分支「<b>{preview.branchTitle}</b>」：{preview.topicCount} 个主题，{preview.folderCount} 个资料目录。<b>App 内不可撤销。</b>
          </p>
          {preview.blocked ? (
            <div className="banner warn" data-testid="purge-blocked">
              <p>下列原文仍被其他地方引用。为避免静默删除正在使用的资料，本次不会清除任何文件。</p>
              <ul>
                {preview.references.map((r) => (
                  <li key={r.itemId}>
                    <b>{r.itemTitle}</b> 被{' '}
                    {r.refs
                      .map((x) => '「' + x.topicTitle + '」的「' + x.itemTitle + '」' + (x.where === 'trash' ? '（在回收站中）' : x.where === 'free' ? '（未挂接分支）' : ''))
                      .join('、')}{' '}
                    引用
                  </li>
                ))}
              </ul>
              <p>请先到这些主题中移除引用，或把资料转交给其中一个主题，再回来永久删除。</p>
            </div>
          ) : (
            <p className="muted">库外链接只解除登记。依赖已清除内容的旧撤销记录会同时标为失效。</p>
          )}
          <button className="link" onClick={() => setShowPaths((v) => !v)} data-testid="purge-toggle-paths">
            {showPaths ? '收起' : '展开'}实际路径
          </button>
          {showPaths && (
            <div className="purge-paths" data-testid="purge-paths">
              <h4>主题（{preview.nodes.length}）</h4>
              <ul>
                {preview.nodes.map((n) => (
                  <li key={n.id}>{n.path.join(' › ')}</li>
                ))}
              </ul>
              <h4>资料目录（{preview.folders.length}）</h4>
              <ul>
                {preview.folders.map((f) => (
                  <li key={f}>
                    <code>{f}</code>
                  </li>
                ))}
              </ul>
              <h4>资料条目（{preview.items.length}）</h4>
              <ul>
                {preview.items.map((it) => (
                  <li key={it.id}>
                    {it.topicTitle} / {it.title} <code>{it.path}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="modal-actions">
            <button onClick={close} data-testid="purge-cancel">
              取消
            </button>
            <button
              className="danger"
              disabled={preview.blocked || busy}
              data-testid="purge-confirm"
              onClick={async () => {
                setBusy(true);
                try {
                  await useKb.getState().purge(trashId);
                } catch {
                  setBusy(false);
                }
              }}
            >
              永久删除
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

function ConflictDialog({ dialog }: { dialog: Extract<DialogState, { kind: 'conflict' }> }) {
  const s = useKb.getState();
  return (
    <Modal title="同名文件冲突" onClose={() => void s.resolveConflict(false)} width={560} testId="conflict-dialog">
      <p>主题目录中已有同名文件。为避免覆盖，没有做任何改动。可以保留两份（新文件以“ (2)”结尾），或取消。</p>
      <ul className="conflict-list">
        {dialog.conflicts.map((c, i) => (
          <li key={i}>
            <div>
              来源：<code>{c.source}</code>
            </div>
            <div>
              已有：<code>{c.target}</code>
            </div>
          </li>
        ))}
      </ul>
      <div className="modal-actions">
        <button onClick={() => void s.resolveConflict(false)} data-testid="conflict-cancel">
          取消
        </button>
        <button className="primary" onClick={() => void s.resolveConflict(true)} data-testid="conflict-keep-both">
          保留两份
        </button>
      </div>
    </Modal>
  );
}

function ExternalDialog({ topicId }: { topicId: string }) {
  const [path, setPath] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const close = (): void => useKb.getState().setDialog(null);
  const submit = async (): Promise<void> => {
    if (!path.trim() || busy) return;
    setBusy(true);
    try {
      await useKb.getState().addExternal(topicId, { path: path.trim(), title: title.trim() || undefined });
      close();
    } catch {
      setBusy(false);
    }
  };
  return (
    <Modal title="登记外部资源" onClose={close} width={520} testId="external-dialog">
      <p className="muted">只登记链接或库外路径，不复制文件。整库复制到别处后，缺失的外部依赖会有提示。</p>
      <label className="field">
        <span>链接或完整路径</span>
        <input
          autoFocus
          data-testid="external-path"
          value={path}
          placeholder="https://… 或 D:\papers\xxx.pdf"
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit();
          }}
        />
      </label>
      <label className="field">
        <span>显示名称（可选）</span>
        <input data-testid="external-title" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void submit()} />
      </label>
      <div className="modal-actions">
        <button onClick={close}>取消</button>
        <button className="primary" disabled={!path.trim() || busy} onClick={() => void submit()} data-testid="external-save">
          登记
        </button>
      </div>
    </Modal>
  );
}

function ReferenceDialog({ topicId }: { topicId: string }) {
  const snapshot = useKb((s) => s.snapshot);
  const index = useKb((s) => s.index);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const all = useMemo(() => {
    const out: { topicId: string; topicTitle: string; item: ResourceItem }[] = [];
    if (!snapshot || !index) return out;
    for (const [tid, cat] of Object.entries(snapshot.catalogs)) {
      if (tid === topicId || !index.byId.has(tid) || index.branch.get(tid)?.kind === 'trash') continue;
      for (const it of cat.items) {
        if (it.kind !== 'reference' && it.kind !== 'external') out.push({ topicId: tid, topicTitle: index.byId.get(tid)?.title ?? tid, item: it });
      }
    }
    return out;
  }, [snapshot, index, topicId]);
  const q = query.trim().toLowerCase();
  const filtered = q ? all.filter((x) => (x.item.title + '\n' + x.item.path + '\n' + x.topicTitle).toLowerCase().includes(q)) : all;
  const close = (): void => useKb.getState().setDialog(null);
  return (
    <Modal title="引用其他主题的资料" onClose={close} width={560} testId="reference-dialog">
      <p className="muted">原文和人工摘要仍归原主题；本主题只增加一条引用，可写自己的使用备注。</p>
      <input autoFocus className="search-line" data-testid="reference-query" value={query} placeholder="按资料名或主题名筛选" onChange={(e) => setQuery(e.target.value)} />
      <div className="pick-list" data-testid="reference-list">
        {filtered.length === 0 ? (
          <p className="empty">没有可引用的资料</p>
        ) : (
          filtered.slice(0, 200).map((x) => (
            <button
              key={x.item.id}
              disabled={busy}
              data-testid="reference-item"
              data-item-id={x.item.id}
              onClick={async () => {
                setBusy(true);
                try {
                  await useKb.getState().addReference(topicId, x.item.id);
                  close();
                } catch {
                  setBusy(false);
                }
              }}
            >
              <Icon name={x.item.kind === 'project' ? 'project' : x.item.kind === 'folder' ? 'folder' : 'file'} />
              <span className="pick-main">
                <span className="pick-title">{x.item.title}</span>
                <span className="pick-sub">
                  {x.topicTitle} › {x.item.path}
                </span>
              </span>
            </button>
          ))
        )}
      </div>
      <div className="modal-actions">
        <button onClick={close}>取消</button>
      </div>
    </Modal>
  );
}

function LinkDialog({ nodeId }: { nodeId: string }) {
  const index = useKb((s) => s.index);
  const snapshot = useKb((s) => s.snapshot);
  const [type, setType] = useState<LinkType>('uses');
  const [query, setQuery] = useState('');
  const [targetId, setTargetId] = useState('');
  const [sourceResourceId, setSourceResourceId] = useState('');
  const [locator, setLocator] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const node = index?.byId.get(nodeId);
  const items = snapshot?.catalogs[nodeId]?.items ?? [];
  const q = query.trim().toLowerCase();
  const targets = useMemo(() => {
    if (!index) return [];
    return [...index.byId.values()]
      .filter((n) => n.id !== nodeId && (!q || (n.title + '\n' + n.aliases.join('\n')).toLowerCase().includes(q)))
      .sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'))
      .slice(0, 200);
  }, [index, nodeId, q]);
  const close = (): void => useKb.getState().setDialog(null);
  const submit = async (): Promise<void> => {
    if (!targetId || busy) return;
    setBusy(true);
    const link: NodeLink = { type, targetNodeId: targetId, sourceResourceId: sourceResourceId || null, locator: locator.trim() || null, note: note.trim() || null };
    try {
      await useKb.getState().addLink(nodeId, link);
      close();
    } catch {
      setBusy(false);
    }
  };
  return (
    <Modal title={'为「' + (node?.title ?? '') + '」添加关联'} onClose={close} width={560} testId="link-dialog">
      <label className="field">
        <span>关系</span>
        <select value={type} onChange={(e) => setType(e.target.value as LinkType)} data-testid="link-type">
          {LINK_TYPES.map((t) => (
            <option key={t} value={t}>
              {LINK_LABELS[t]}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>目标主题</span>
        <input autoFocus value={query} placeholder="输入名称或别名筛选" data-testid="link-query" onChange={(e) => setQuery(e.target.value)} />
      </label>
      <div className="pick-list" data-testid="link-targets">
        {targets.map((n) => (
          <button key={n.id} className={targetId === n.id ? 'active' : undefined} data-testid="link-target" data-node-id={n.id} onClick={() => setTargetId(n.id)}>
            <Icon name={n.storageType === 'folder' ? 'folder' : 'text'} />
            <span className="pick-main">
              <span className="pick-title">
                {n.title}
                {index?.branch.get(n.id)?.kind === 'trash' && <span className="chip warn">在回收站中</span>}
              </span>
              {n.aliases.length > 0 && <span className="pick-sub">{n.aliases.join('、')}</span>}
            </span>
          </button>
        ))}
      </div>
      {items.length > 0 && (
        <label className="field">
          <span>依据的资料（可选）</span>
          <select value={sourceResourceId} onChange={(e) => setSourceResourceId(e.target.value)} data-testid="link-source">
            <option value="">不指定</option>
            {items.map((it) => (
              <option key={it.id} value={it.id}>
                {it.title}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="field-row">
        <label className="field">
          <span>原文定位（可选）</span>
          <input value={locator} placeholder="页码、章节或时间点" data-testid="link-locator" onChange={(e) => setLocator(e.target.value)} />
        </label>
        <label className="field">
          <span>说明（可选）</span>
          <input value={note} data-testid="link-note" onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
      <div className="modal-actions">
        <button onClick={close}>取消</button>
        <button className="primary" disabled={!targetId || busy} onClick={() => void submit()} data-testid="link-save">
          保存
        </button>
      </div>
    </Modal>
  );
}

function ConfirmDialog({ dialog }: { dialog: Extract<DialogState, { kind: 'confirm' }> }) {
  const close = (): void => useKb.getState().setDialog(null);
  return (
    <Modal title={dialog.title} onClose={close} width={460} testId="confirm-dialog">
      <p>{dialog.message}</p>
      <div className="modal-actions">
        <button onClick={close} data-testid="confirm-cancel">
          取消
        </button>
        <button
          className={dialog.danger ? 'danger' : 'primary'}
          data-testid="confirm-ok"
          onClick={() => {
            close();
            dialog.onConfirm();
          }}
        >
          {dialog.confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
