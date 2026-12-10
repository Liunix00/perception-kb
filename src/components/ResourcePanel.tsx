
// 右侧资料面板：所选主题的标题、资料条目、人工摘要、备注、出处、文件树、知识关联与预览。

import { useEffect, useState, type ReactNode } from 'react';
import { errMsg, isComposing, kb } from '../api';
import { useKb } from '../store';
import { LINK_LABELS, type CatalogDoc, type ItemStatus, type NodeRecord, type ResourceItem, type ResourceSource, type TreeEntry, type UnregisteredEntry } from '../types';
import { EditableLine, EditableText, formatBytes } from './Common';
import { Icon, iconForFile } from './icons';
import { Preview } from './Preview';

function iconFor(item: ResourceItem): string {
  if (item.kind === 'project') return 'project';
  if (item.kind === 'folder') return 'folder';
  if (item.kind === 'reference') return 'link';
  if (item.kind === 'external') return 'external';
  return iconForFile(item.path);
}

export function ResourcePanel() {
  const width = useKb((s) => s.rightWidth);
  const index = useKb((s) => s.index);
  const snapshot = useKb((s) => s.snapshot);
  const selectedId = useKb((s) => s.selectedId);

  const startResize = (e: React.PointerEvent): void => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = width;
    const onMove = (ev: PointerEvent): void => useKb.getState().setRightWidth(w0 - (ev.clientX - x0));
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const node = selectedId && index ? index.byId.get(selectedId) : undefined;
  const onDrop = (e: React.DragEvent): void => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (!node) return;
    const s = useKb.getState();
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => window.kb.pathForFile(f))
      .filter((p) => !!p);
    if (!paths.length) return;
    if (node.storageType !== 'folder') {
      s.toast('info', '「' + node.title + '」是纯文字主题，请先为它建立资料目录');
      return;
    }
    void s.addFiles(node.id, paths);
  };

  return (
    <aside
      className="right"
      style={{ width }}
      data-testid="resource-panel"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={onDrop}
    >
      <div className="resizer" onPointerDown={startResize} title="拖动调整宽度" />
      {node && index && snapshot ? <TopicView key={node.id} node={node} /> : <div className="panel-empty">在画布上选择一个主题</div>}
    </aside>
  );
}

function TopicView({ node }: { node: NodeRecord }) {
  const index = useKb((s) => s.index);
  const snapshot = useKb((s) => s.snapshot);
  const preview = useKb((s) => s.preview);
  const [editingTitle, setEditingTitle] = useState(false);
  const [editingAliases, setEditingAliases] = useState(false);
  const [aliasText, setAliasText] = useState('');
  if (!index || !snapshot) return null;
  const s = useKb.getState();
  const branch = index.branch.get(node.id);
  const level = index.level.get(node.id);
  const problems = (index.problemsByNode.get(node.id) ?? []).filter((p) => p.severity !== 'info');
  const catalog = snapshot.catalogs[node.id];
  // 目录确实不在原处（缺失、越界，或原目录不在且有多个同 ID 候选）时给出“需要重新定位”的入口；资料条目照常列出，仍可阅读。
  const folderMissing = problems.some(
    (p) => p.code === 'folder-missing' || p.code === 'folder-outside' || (p.code === 'folder-ambiguous' && p.severity === 'error'),
  );

  const saveTitle = (value: string): void => {
    setEditingTitle(false);
    const t = value.trim();
    if (t && t !== node.title) void s.updateNode(node.id, { title: t });
  };
  const saveAliases = (): void => {
    setEditingAliases(false);
    const list = aliasText
      .split(/[、,，;；]/)
      .map((a) => a.trim())
      .filter(Boolean);
    if (list.join('\n') !== node.aliases.join('\n')) void s.updateNode(node.id, { aliases: list });
  };

  return (
    <div className="topic">
      <div className="topic-scroll">
        <header className="topic-head">
          <div className="topic-title-row">
            <Icon name={node.storageType === 'folder' ? 'folder' : 'text'} size={20} />
            {editingTitle ? (
              <input
                className="title-input"
                autoFocus
                defaultValue={node.title}
                data-testid="topic-title-input"
                aria-label="主题名称"
                onBlur={(e) => saveTitle(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (isComposing(e.nativeEvent)) return;
                  if (e.key === 'Enter') e.currentTarget.blur();
                  else if (e.key === 'Escape') setEditingTitle(false);
                }}
              />
            ) : (
              <h2 data-testid="topic-title" onDoubleClick={() => setEditingTitle(true)}>
                {node.title}
              </h2>
            )}
            <button className="icon-btn" title="重命名" onClick={() => setEditingTitle(true)} data-testid="topic-rename">
              <Icon name="pencil" />
            </button>
          </div>
          <div className="topic-meta">
            <span className="chip" data-testid="topic-level">
              {level !== undefined ? '第 ' + level + ' 级' : branch?.kind === 'trash' ? '在回收站中' : '未挂接'}
            </span>
            <span className="chip" data-testid="topic-storage">
              {node.storageType === 'folder' ? '资料主题' : '纯文字主题'}
            </span>
            <span className="kind-edit">
              性质
              <EditableLine value={node.kind} placeholder="方向、算法、概念、问题…" onSave={(v) => void s.updateNode(node.id, { kind: v })} ariaLabel="主题性质" testId="topic-kind" />
            </span>
          </div>
          <div className="topic-aliases" data-testid="topic-aliases">
            <span className="muted">别名</span>
            {editingAliases ? (
              <input
                autoFocus
                value={aliasText}
                placeholder="用顿号或逗号分隔，如：Zhang calibration、平面标定法"
                data-testid="topic-aliases-input"
                onChange={(e) => setAliasText(e.target.value)}
                onBlur={saveAliases}
                onKeyDown={(e) => {
                  if (isComposing(e.nativeEvent)) return;
                  if (e.key === 'Enter') e.currentTarget.blur();
                  else if (e.key === 'Escape') setEditingAliases(false);
                }}
              />
            ) : (
              <button
                className="alias-btn"
                data-testid="topic-aliases-edit"
                onClick={() => {
                  setAliasText(node.aliases.join('、'));
                  setEditingAliases(true);
                }}
              >
                {node.aliases.length ? node.aliases.join('、') : '点击添加英文名或简称'}
              </button>
            )}
          </div>
          {node.folder && (
            <div className="topic-folder" title="主题目录（相对库根）">
              <code>{node.folder}</code>
            </div>
          )}
        </header>

        {branch?.kind === 'trash' && <div className="banner warn">这个分支在回收站中。在左侧回收站按住整块拖回画布即可取回。</div>}
        {branch?.kind === 'free' && <div className="banner info">未挂接的自由分支。拖到某个主题上即可挂接，并显示全库层级。</div>}
        {problems.map((p) => (
          <div key={p.id} className={'banner ' + (p.severity === 'error' ? 'error' : 'warn')} data-testid="topic-problem">
            <span>{p.message}</span>
            <button className="link" onClick={() => s.setHealthOpen(true)}>
              打开体检
            </button>
          </div>
        ))}

        {node.storageType === 'text' ? (
          <section className="note">
            <label className="field-label">文字笔记</label>
            <EditableText value={node.note} rows={9} placeholder="记录要点、面试回答提纲……" onSave={(v) => void s.updateNode(node.id, { note: v })} ariaLabel="文字笔记" testId="topic-note" />
          </section>
        ) : (
          <>
            {folderMissing && (
              <div className="empty-state" data-testid="folder-missing">
                <Icon name="warning" size={26} />
                <p>目录需要重新定位</p>
                <p className="muted">原目录 {node.folder} 不在原处，资料条目仍可阅读。</p>
                <button onClick={() => s.setHealthOpen(true)}>打开库体检处理</button>
              </div>
            )}
            <ItemsSection node={node} catalog={catalog} />
          </>
        )}

        <LinksSection node={node} />
      </div>
      {preview && preview.topicId === node.id && <PreviewPane />}
    </div>
  );
}

function ItemsSection({ node, catalog }: { node: NodeRecord; catalog: CatalogDoc | undefined }) {
  const snapshot = useKb((s) => s.snapshot);
  const filter = useKb((s) => s.itemFilter);
  if (!snapshot) return null;
  const s = useKb.getState();
  const items = catalog?.items ?? [];
  const statusOf = (id: string): ItemStatus | undefined => snapshot.itemStatus[id];
  const isTodo = (it: ResourceItem): boolean => !it.humanSummary || !it.humanSummary.trim();
  const isIssue = (it: ResourceItem): boolean => {
    const st = statusOf(it.id);
    return !!st && !st.exists;
  };
  const todo = items.filter(isTodo).length;
  const issues = items.filter(isIssue).length;
  const unregistered = snapshot.unregistered[node.id] ?? [];
  const visible = items.filter((it) => (filter === 'todo' ? isTodo(it) : filter === 'issues' ? isIssue(it) : true));

  const pickFiles = async (): Promise<void> => {
    try {
      const paths = (await kb.pickFiles(node.id)) as string[];
      if (paths.length) await s.addFiles(node.id, paths);
    } catch (e) {
      s.toast('error', errMsg(e));
    }
  };
  const pickFolder = async (): Promise<void> => {
    try {
      const dir = (await kb.pickFolder('选择要复制进主题目录的文件夹')) as string | null;
      if (dir) await s.addFiles(node.id, [dir]);
    } catch (e) {
      s.toast('error', errMsg(e));
    }
  };

  return (
    <section className="items" data-testid="items-section">
      <div className="items-toolbar">
        <button className="primary small" onClick={() => void pickFiles()} data-testid="add-files">
          <Icon name="plus" /> 添加资料
        </button>
        <button className="small" onClick={() => void pickFolder()} data-testid="add-folder" title="把一个文件夹整体复制进主题目录，按一个对象登记">
          <Icon name="folder" /> 添加文件夹
        </button>
        <button className="small" onClick={() => s.setDialog({ kind: 'external', topicId: node.id })} data-testid="add-external">
          <Icon name="external" /> 外部资源
        </button>
        <button className="small" onClick={() => s.setDialog({ kind: 'reference', topicId: node.id })} data-testid="add-reference">
          <Icon name="link" /> 引用
        </button>
        <span className="grow" />
        <button
          className="icon-btn"
          title="在文件管理器中显示主题目录"
          data-testid="reveal-folder"
          onClick={() => void kb.reveal(snapshot.rootDir + '/' + (node.folder as string)).catch((e) => s.toast('error', errMsg(e)))}
        >
          <Icon name="folderOpen" />
        </button>
        <button className="icon-btn" title="刷新磁盘内容（Ctrl+R）" onClick={() => void s.refresh()} data-testid="refresh">
          <Icon name="refresh" />
        </button>
      </div>
      <div className="items-filter">
        <button className={filter === 'all' ? 'active' : undefined} onClick={() => s.setItemFilter('all')} data-testid="filter-all">
          附件 {items.length}
        </button>
        <button className={filter === 'unregistered' ? 'active' : undefined} onClick={() => s.setItemFilter('unregistered')} data-testid="filter-unregistered">
          未登记 {unregistered.length}
        </button>
        <button className={filter === 'todo' ? 'active' : undefined} onClick={() => s.setItemFilter('todo')} data-testid="filter-todo">
          待写摘要 {todo}
        </button>
        <button className={filter === 'issues' ? 'active' : undefined} onClick={() => s.setItemFilter('issues')} data-testid="filter-issues">
          需处理 {issues}
        </button>
      </div>
      {filter === 'unregistered' ? (
        unregistered.length === 0 ? (
          <p className="empty" data-testid="no-unregistered">
            主题目录里没有未登记的条目
          </p>
        ) : (
          <ul className="item-list">
            {unregistered.map((e) => (
              <UnregisteredCard key={e.path} topicId={node.id} entry={e} />
            ))}
          </ul>
        )
      ) : items.length === 0 ? (
        <div className="empty-state" data-testid="no-items">
          <Icon name="folderOpen" size={26} />
          <p>暂无资料</p>
          <p className="muted">把文件拖到这里，或点“添加资料”。</p>
          {unregistered.length > 0 && (
            <button onClick={() => s.setItemFilter('unregistered')} data-testid="goto-unregistered">
              目录里有 {unregistered.length} 项未登记
            </button>
          )}
        </div>
      ) : visible.length === 0 ? (
        <p className="empty">没有符合筛选条件的资料</p>
      ) : (
        <ul className="item-list">
          {visible.map((it) => (
            <ItemCard key={it.id} topicId={node.id} item={it} status={statusOf(it.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** 未登记条目里正在写的草稿：切换标签或主题时不必重写。 */
const unregisteredDrafts = new Map<string, { summary: string; notes: string; kind: 'file' | 'project' | 'folder' }>();

function draftKey(topicId: string, itemPath: string): string {
  return topicId + '\u0000' + itemPath;
}

/** 未登记条目：先写人工摘要，再确认登记。登记前不写清单。 */
function UnregisteredCard({ topicId, entry }: { topicId: string; entry: UnregisteredEntry }) {
  const preview = useKb((s) => s.preview);
  const key = draftKey(topicId, entry.path);
  const saved = unregisteredDrafts.get(key);
  const [summary, setSummary] = useState(saved?.summary ?? '');
  const [notes, setNotes] = useState(saved?.notes ?? '');
  const [kind, setKind] = useState<'file' | 'project' | 'folder'>(saved?.kind ?? entry.kind);
  const [busy, setBusy] = useState(false);
  const s = useKb.getState();

  const remember = (next: Partial<{ summary: string; notes: string; kind: 'file' | 'project' | 'folder' }>): void => {
    const cur = unregisteredDrafts.get(key) ?? { summary, notes, kind };
    unregisteredDrafts.set(key, { ...cur, ...next });
  };

  const isPreviewing = !!preview && preview.topicId === topicId && preview.abs === entry.resolvedPath;
  const canRegister = summary.trim().length > 0 && !busy;

  const register = async (): Promise<void> => {
    if (!canRegister) return;
    setBusy(true);
    try {
      await s.registerItem(topicId, {
        path: entry.path,
        humanSummary: summary,
        notes: notes.trim() || null,
        kind: entry.isDirectory ? kind : undefined,
      });
      unregisteredDrafts.delete(key);
    } catch {
      /* 失败原因已由 store 提示，草稿保留 */
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={'item unregistered' + (isPreviewing ? ' active' : '')} data-testid="unregistered" data-path={entry.path} data-kind={entry.kind}>
      <div className="item-head">
        <Icon name={entry.kind === 'project' ? 'project' : entry.kind === 'folder' ? 'folder' : iconForFile(entry.path)} size={18} />
        <span className="item-title" data-testid="unregistered-title" title={entry.path}>
          {entry.title}
        </span>
        <div className="item-actions">
          {!entry.isDirectory && (
            <button className="icon-btn" title="预览" onClick={() => void s.openPathPreview(topicId, entry.path, entry.resolvedPath)} data-testid="unregistered-preview">
              <Icon name="eye" />
            </button>
          )}
          <button className="icon-btn" title="用系统默认程序打开" onClick={() => void kb.openPath(entry.resolvedPath).catch((e) => s.toast('error', errMsg(e)))} data-testid="unregistered-open">
            <Icon name="external" />
          </button>
          <button className="icon-btn" title="在文件管理器中显示" onClick={() => void kb.reveal(entry.resolvedPath).catch((e) => s.toast('error', errMsg(e)))} data-testid="unregistered-reveal">
            <Icon name="folderOpen" />
          </button>
        </div>
      </div>
      <div className="item-path">
        <code>{entry.path}</code>
        {!entry.isDirectory && entry.size !== undefined && <span className="muted">{formatBytes(entry.size)}</span>}
      </div>
      <div className="item-chips">
        <span className="chip warn" data-testid="chip-unregistered">
          未登记
        </span>
        {entry.isDirectory && <span className="chip">文件夹按一个对象登记</span>}
      </div>
      <label className="field-label">人工摘要（写完才能确认登记）</label>
      <textarea
        className="editable"
        rows={3}
        value={summary}
        placeholder="讲的是什么、对学习有什么用"
        aria-label="人工摘要"
        data-testid="unregistered-summary"
        onChange={(e) => {
          setSummary(e.currentTarget.value);
          remember({ summary: e.currentTarget.value });
        }}
        onKeyDown={(e) => {
          if (isComposing(e.nativeEvent)) return;
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void register();
          }
        }}
      />
      <label className="field-label">备注（可选）</label>
      <textarea
        className="editable"
        rows={2}
        value={notes}
        placeholder="踩坑经验、面试追问、复习提醒"
        aria-label="备注"
        data-testid="unregistered-notes"
        onChange={(e) => {
          setNotes(e.currentTarget.value);
          remember({ notes: e.currentTarget.value });
        }}
      />
      <div className="item-register">
        {entry.isDirectory && (
          <label className="muted">
            登记为{' '}
            <select
              className="role-select"
              value={kind === 'project' ? 'project' : 'folder'}
              aria-label="目录的登记方式"
              data-testid="unregistered-kind"
              onChange={(e) => {
                const v = e.currentTarget.value === 'project' ? 'project' : 'folder';
                setKind(v);
                remember({ kind: v });
              }}
            >
              <option value="folder">普通目录</option>
              <option value="project">项目</option>
            </select>
          </label>
        )}
        <span className="grow" />
        <button className="primary small" disabled={!canRegister} onClick={() => void register()} data-testid="unregistered-register">
          确认登记
        </button>
      </div>
      {!summary.trim() && <p className="muted">先写人工摘要，再确认登记。</p>}
    </li>
  );
}

function ItemCard({ topicId, item, status }: { topicId: string; item: ResourceItem; status: ItemStatus | undefined }) {
  const index = useKb((s) => s.index);
  const snapshot = useKb((s) => s.snapshot);
  const preview = useKb((s) => s.preview);
  const focusItem = useKb((s) => s.focusItem);
  const [showSource, setShowSource] = useState(false);
  const [showTree, setShowTree] = useState(false);
  const [candidates, setCandidates] = useState<string[] | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [editingPath, setEditingPath] = useState(false);
  const s = useKb.getState();

  const autoFocus = focusItem?.itemId === item.id && focusItem.topicId === topicId;
  useEffect(() => {
    if (autoFocus) useKb.getState().setFocusItem(null);
  }, [autoFocus]);

  const isPreviewing = preview?.itemId === item.id && preview.topicId === topicId;
  const missing = !!status && !status.exists;
  const hasSummary = !!item.humanSummary && item.humanSummary.trim().length > 0;
  const isUrl = item.kind === 'external' && /^https?:\/\//i.test(item.path);
  const origin = item.kind === 'reference' && status?.origin ? index?.byId.get(status.origin.topicId) : undefined;
  const canPreview = !missing && (item.kind !== 'external' || isUrl || !!status?.resolvedPath);
  const src = item.source ?? {};
  const sourceSummary = [src.authors, src.year, src.locator].filter(Boolean).join(' · ');
  const isDir = item.kind === 'project' || item.kind === 'folder';

  const open = (): void => {
    const p = isUrl ? kb.openExternal(item.path) : status?.resolvedPath ? kb.openPath(status.resolvedPath) : Promise.reject(new Error('文件不存在'));
    void p.catch((e) => s.toast('error', errMsg(e)));
  };

  return (
    <li className={'item' + (isPreviewing ? ' active' : '')} data-testid="item" data-item-id={item.id} data-kind={item.kind}>
      <div className="item-head">
        <Icon name={iconFor(item)} size={18} />
        {editingTitle ? (
          <input
            className="title-input"
            autoFocus
            defaultValue={item.title}
            data-testid="item-title-input"
            onBlur={(e) => {
              setEditingTitle(false);
              const t = e.currentTarget.value.trim();
              if (t && t !== item.title) void s.updateItem(topicId, item.id, { title: t });
            }}
            onKeyDown={(e) => {
              if (isComposing(e.nativeEvent)) return;
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') setEditingTitle(false);
            }}
          />
        ) : (
          <button className="item-title" onClick={() => canPreview && void s.openItemPreview(topicId, item.id)} onDoubleClick={() => setEditingTitle(true)} title={canPreview ? '单击预览，双击改名' : item.path} data-testid="item-title">
            {item.title}
          </button>
        )}
        <div className="item-actions">
          {canPreview && (
            <button className="icon-btn" title="预览" onClick={() => void s.openItemPreview(topicId, item.id)} data-testid="item-preview">
              <Icon name="eye" />
            </button>
          )}
          <button className="icon-btn" title={isUrl ? '在浏览器中打开' : '用系统默认程序打开'} onClick={open} disabled={missing} data-testid="item-open">
            <Icon name="external" />
          </button>
          {!isUrl && (
            <button className="icon-btn" title="在文件管理器中显示" disabled={missing} onClick={() => status?.resolvedPath && void kb.reveal(status.resolvedPath).catch((e) => s.toast('error', errMsg(e)))}>
              <Icon name="folderOpen" />
            </button>
          )}
          <button className="icon-btn danger" title="移除登记（文件保留在主题目录中）" onClick={() => void s.removeItem(topicId, item.id)} data-testid="item-remove">
            <Icon name="close" />
          </button>
        </div>
      </div>
      <div className="item-path">
        <code>{item.path}</code>
        {item.kind === 'reference' && (
          <span className="chip">
            引用{origin ? ' · 来自「' + origin.title + '」' : ''}
          </span>
        )}
        {item.kind === 'external' && <span className="chip">外部资源</span>}
        {item.kind === 'project' && <span className="chip">项目</span>}
        {item.kind === 'folder' && <span className="chip">目录</span>}
        {item.entryPoint && <span className="chip">入口 {item.entryPoint}</span>}
      </div>
      <div className="item-chips">
        {missing && (
          <span className="chip error" data-testid="chip-missing">
            {item.kind === 'external' ? '库外文件不存在' : '需要重新定位'}
          </span>
        )}
        {hasSummary ? (
          <span className="chip ok" data-testid="chip-summarized">
            已整理
          </span>
        ) : (
          <span className="chip" data-testid="chip-todo">
            待写人工摘要
          </span>
        )}
      </div>

      {missing && item.kind !== 'reference' && item.kind !== 'external' && (
        <div className="item-fix" data-testid="relink-box">
          <button
            onClick={async () => {
              const list = await s.loadCandidates(topicId, item.id);
              setCandidates(list);
            }}
            data-testid="relink-find"
          >
            重新定位…
          </button>
          {candidates &&
            (candidates.length ? (
              <ul className="candidates">
                {candidates.map((c) => (
                  <li key={c}>
                    <button onClick={() => void s.relink(topicId, item.id, c)} data-testid="relink-candidate">
                      {c}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="muted">库内没有找到同名或相同内容的文件</span>
            ))}
        </div>
      )}
      {item.kind === 'external' && !isUrl && (missing || editingPath) && (
        <div className="item-fix">
          <span className="muted">库外路径</span>
          <EditableLine
            value={item.path}
            onSave={(v) => {
              setEditingPath(false);
              void s.updateItem(topicId, item.id, { path: v });
            }}
            ariaLabel="库外路径"
            testId="external-path-edit"
          />
        </div>
      )}

      <label className="field-label">人工摘要</label>
      <EditableText value={item.humanSummary ?? ''} placeholder="待写人工摘要：讲的是什么、对学习有什么用" onSave={(v) => void s.updateItem(topicId, item.id, { humanSummary: v })} autoFocus={autoFocus} ariaLabel="人工摘要" testId="item-summary" />
      <label className="field-label">备注</label>
      <EditableText value={item.notes ?? ''} placeholder="踩坑经验、面试追问、复习提醒" onSave={(v) => void s.updateItem(topicId, item.id, { notes: v })} ariaLabel="备注" testId="item-notes" />

      <div className="item-more">
        <button className="link" onClick={() => setShowSource((v) => !v)} data-testid="item-source-toggle">
          {showSource ? '收起出处' : '出处与定位'}
          {!showSource && sourceSummary && <span className="muted"> · {sourceSummary}</span>}
        </button>
        {isDir && (
          <button className="link" onClick={() => setShowTree((v) => !v)} data-testid="item-tree-toggle">
            {showTree ? '收起文件树' : '展开文件树'}
          </button>
        )}
        {isDir && (
          <button className="link" onClick={() => void s.updateItem(topicId, item.id, { kind: item.kind === 'project' ? 'folder' : 'project' })} data-testid="item-kind-toggle">
            {item.kind === 'project' ? '改按普通目录显示' : '改按项目显示'}
          </button>
        )}
        {item.kind === 'external' && !isUrl && !editingPath && (
          <button className="link" onClick={() => setEditingPath(true)}>
            改路径
          </button>
        )}
      </div>
      {showSource && <SourceEditor topicId={topicId} item={item} />}
      {showTree && isDir && <TreeView topicId={topicId} item={item} />}
      {snapshot && item.aiSummary && (
        <div className="ai-summary">
          <span className="muted">AI 摘要（独立字段，不代替人工摘要）</span>
          <p>{item.aiSummary}</p>
        </div>
      )}
    </li>
  );
}

function SourceEditor({ topicId, item }: { topicId: string; item: ResourceItem }) {
  const s = useKb.getState();
  const src = item.source ?? {};
  const [year, setYear] = useState(src.year != null ? String(src.year) : '');
  useEffect(() => setYear(src.year != null ? String(src.year) : ''), [src.year]);
  const save = (patch: Partial<ResourceSource>): void => void s.updateItem(topicId, item.id, { source: { ...src, ...patch } });
  return (
    <div className="source-editor" data-testid="source-editor">
      <label className="field">
        <span>链接</span>
        <EditableLine value={src.url ?? ''} placeholder="https://doi.org/…" onSave={(v) => save({ url: v || null })} ariaLabel="出处链接" testId="source-url" />
      </label>
      <label className="field">
        <span>定位</span>
        <EditableLine value={src.locator ?? ''} placeholder="页码、章节或时间点" onSave={(v) => save({ locator: v || null })} ariaLabel="原文定位" testId="source-locator" />
      </label>
      <div className="field-row">
        <label className="field">
          <span>作者</span>
          <EditableLine value={src.authors ?? ''} onSave={(v) => save({ authors: v || null })} ariaLabel="作者" />
        </label>
        <label className="field">
          <span>年份</span>
          <EditableLine
            value={year}
            onSave={(v) => {
              const n = Number(v.trim());
              save({ year: v.trim() && Number.isFinite(n) ? Math.round(n) : null });
            }}
            ariaLabel="年份"
            testId="source-year"
          />
        </label>
        <label className="field">
          <span>版本</span>
          <EditableLine value={src.version ?? ''} onSave={(v) => save({ version: v || null })} ariaLabel="版本" />
        </label>
      </div>
    </div>
  );
}

const ROLE_LABELS: [keyof NonNullable<ResourceItem['project']>, string][] = [
  ['readme', 'README'],
  ['entry', '入口'],
  ['environment', '环境'],
  ['sample', '样例'],
];

function TreeView({ topicId, item }: { topicId: string; item: ResourceItem }) {
  const snapshot = useKb((s) => s.snapshot);
  const [dirs, setDirs] = useState<Record<string, TreeEntry[]>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({ '': true });
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = useKb.getState();
  const baseAbs = snapshot?.itemStatus[item.id]?.resolvedPath;

  const load = async (sub: string): Promise<void> => {
    try {
      const res = await s.listTree(topicId, item.id, sub);
      setDirs((d) => ({ ...d, [sub]: res.entries }));
      if (res.truncated) setTruncated(true);
    } catch (e) {
      setError(errMsg(e));
    }
  };
  useEffect(() => {
    void load('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  const toggle = (sub: string): void => {
    setOpen((o) => ({ ...o, [sub]: !o[sub] }));
    if (!dirs[sub]) void load(sub);
  };

  const roles = item.project ?? {};
  const roleOf = (rel: string): string[] => {
    const out: string[] = [];
    if (item.entryPoint === rel) out.push('入口');
    for (const [key, label] of ROLE_LABELS) if (roles[key] === rel) out.push(label);
    return [...new Set(out)];
  };
  const currentRole = (rel: string): string => {
    if (roles.readme === rel) return 'readme';
    if (roles.entry === rel || item.entryPoint === rel) return 'entry';
    if (roles.environment === rel) return 'environment';
    if (roles.sample === rel) return 'sample';
    return '';
  };
  const setRole = (rel: string, role: string): void => {
    if (role === 'entry') {
      void s.updateItem(topicId, item.id, { entryPoint: rel });
      return;
    }
    const next = { ...roles };
    for (const key of Object.keys(next) as (keyof typeof next)[]) if (next[key] === rel) delete next[key];
    if (role) next[role as keyof typeof next] = rel;
    void s.updateItem(topicId, item.id, { project: next, entryPoint: item.entryPoint === rel ? null : item.entryPoint });
  };

  const render = (sub: string, depth: number): ReactNode =>
    (dirs[sub] ?? []).map((e) => {
      const rel = sub ? sub + '/' + e.name : e.name;
      const isDir = e.type === 'dir';
      const tags = isDir ? [] : roleOf(rel);
      return (
        <div key={rel}>
          <div className="tree-row" style={{ paddingLeft: 4 + depth * 14 }} data-testid="tree-row" data-rel={rel}>
            {isDir ? (
              <button className="icon-btn twist" onClick={() => toggle(rel)} aria-label="展开或收起">
                <Icon name={open[rel] ? 'chevronDown' : 'chevronRight'} size={13} />
              </button>
            ) : (
              <span className="twist-space" />
            )}
            <Icon name={isDir ? 'folder' : iconForFile(e.name)} size={14} />
            <button
              className="tree-name"
              title={isDir ? e.name : e.name + '（单击预览）'}
              onClick={() => {
                if (!isDir) void s.openTreeFilePreview(topicId, item.id, rel);
              }}
            >
              {e.name}
            </button>
            {tags.length > 0 && <span className="chip ok">{tags.join(' · ')}</span>}
            {!isDir && <span className="muted tree-size">{formatBytes(e.size)}</span>}
            {e.heavy && <span className="chip warn">依赖或构建目录</span>}
            {!isDir && baseAbs && (
              <button className="icon-btn" title="用系统默认程序打开" onClick={() => void kb.openPath(baseAbs + '/' + rel).catch((err) => s.toast('error', errMsg(err)))}>
                <Icon name="external" size={13} />
              </button>
            )}
            {!isDir && item.kind === 'project' && (
              <select className="role-select" value={currentRole(rel)} aria-label="指定角色" onChange={(ev) => setRole(rel, ev.target.value)}>
                <option value="">无角色</option>
                <option value="readme">README</option>
                <option value="entry">入口</option>
                <option value="environment">环境</option>
                <option value="sample">样例</option>
              </select>
            )}
          </div>
          {isDir && open[rel] && render(rel, depth + 1)}
        </div>
      );
    });

  return (
    <div className="tree" data-testid="item-tree">
      {error && <p className="banner error">{error}</p>}
      {!dirs[''] && !error && <p className="muted">正在读取…</p>}
      {dirs[''] && dirs[''].length === 0 && <p className="muted">空目录</p>}
      {render('', 0)}
      {truncated && <p className="muted">条目太多，只列出前 1000 项。</p>}
    </div>
  );
}

function LinksSection({ node }: { node: NodeRecord }) {
  const index = useKb((s) => s.index);
  const snapshot = useKb((s) => s.snapshot);
  if (!index || !snapshot) return null;
  const s = useKb.getState();
  const findItem = (id: string | null | undefined): ResourceItem | null => {
    if (!id) return null;
    const topicId = index.itemOwner.get(id);
    if (!topicId) return null;
    return snapshot.catalogs[topicId]?.items.find((x) => x.id === id) ?? null;
  };
  return (
    <section className="links" data-testid="links-section">
      <div className="section-head">
        <h3>知识关联</h3>
        <button className="link" onClick={() => s.setDialog({ kind: 'link', nodeId: node.id })} data-testid="add-link">
          + 关联主题
        </button>
      </div>
      {node.links.length === 0 ? (
        <p className="muted">还没有关联。可注明先修、使用、改进、应用于或相关。</p>
      ) : (
        <ul>
          {node.links.map((l, i) => {
            const target = index.byId.get(l.targetNodeId);
            const inTrash = index.branch.get(l.targetNodeId)?.kind === 'trash';
            const src = findItem(l.sourceResourceId);
            return (
              <li key={i} data-testid="link-row">
                <span className="chip link-type">{LINK_LABELS[l.type]}</span>
                <button className="link-target" onClick={() => s.reveal(l.targetNodeId)} disabled={!target} data-testid="link-jump">
                  {target?.title ?? '（主题已不存在）'}
                  {inTrash && <span className="chip warn">在回收站中</span>}
                </button>
                {src && <span className="muted">依据：{src.title}</span>}
                {l.locator && <span className="muted">定位：{l.locator}</span>}
                {l.note && <span className="muted">{l.note}</span>}
                <span className="grow" />
                <button className="icon-btn danger" title="移除这条关联" onClick={() => void s.removeLink(node.id, i)} data-testid="link-remove">
                  <Icon name="close" size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function PreviewPane() {
  const preview = useKb((s) => s.preview);
  if (!preview) return null;
  const s = useKb.getState();
  return (
    <section className="preview-pane" data-testid="preview-pane">
      <header>
        <Icon name={iconForFile(preview.name)} />
        <span className="pv-name" title={preview.abs ?? preview.url ?? ''}>
          {preview.name}
        </span>
        <span className="grow" />
        {preview.abs && (
          <button className="icon-btn" title="用系统默认程序打开" onClick={() => void kb.openPath(preview.abs as string).catch((e) => s.toast('error', errMsg(e)))}>
            <Icon name="external" />
          </button>
        )}
        {preview.abs && (
          <button className="icon-btn" title="在文件管理器中显示" onClick={() => void kb.reveal(preview.abs as string).catch((e) => s.toast('error', errMsg(e)))}>
            <Icon name="folderOpen" />
          </button>
        )}
        <button className="icon-btn" title="关闭预览" onClick={() => s.closePreview()} data-testid="preview-close">
          <Icon name="close" />
        </button>
      </header>
      <div className="pv-body">
        <Preview target={preview} onRecord={(text) => void s.recordLocator(text)} />
      </div>
    </section>
  );
}
