
// 搜索：按中英文名称、别名或资料名定位主题与资料条目。常规搜索只面向仍在使用的主题。

import { useEffect, useMemo, useRef, useState } from 'react';
import { isComposing } from '../api';
import { searchLibrary, type SearchHit } from '../model';
import { useKb } from '../store';
import { Icon } from './icons';

export function SearchPanel() {
  const open = useKb((s) => s.searchOpen);
  const index = useKb((s) => s.index);
  const [query, setQuery] = useState('');
  const [includeTrash, setIncludeTrash] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [open]);

  const hits = useMemo(() => (index && open ? searchLibrary(index, query, includeTrash) : []), [index, query, includeTrash, open]);
  useEffect(() => setActive(0), [query, includeTrash]);

  if (!open || !index) return null;
  const close = (): void => useKb.getState().setSearchOpen(false);
  const openHit = (hit: SearchHit): void => {
    const s = useKb.getState();
    s.setSearchOpen(false);
    s.reveal(hit.nodeId);
    if (hit.itemId) void s.openItemPreview(hit.nodeId, hit.itemId);
  };

  return (
    <div className="overlay soft" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="search" data-testid="search-panel">
        <div className="search-input">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            data-testid="search-input"
            value={query}
            placeholder="搜索主题名称、别名或资料名"
            aria-label="搜索"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (isComposing(e.nativeEvent)) return;
              if (e.key === 'Escape') close();
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, hits.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === 'Enter' && hits[active]) {
                e.preventDefault();
                openHit(hits[active]);
              }
            }}
          />
          <label className="check">
            <input type="checkbox" checked={includeTrash} onChange={(e) => setIncludeTrash(e.target.checked)} data-testid="search-include-trash" />
            包含回收站
          </label>
          <button className="icon-btn" onClick={close} aria-label="关闭搜索">
            <Icon name="close" />
          </button>
        </div>
        <div className="search-results" data-testid="search-results">
          {!query.trim() ? (
            <p className="empty">输入中英文名称、别名或资料名。常规搜索只面向仍在使用的主题。</p>
          ) : hits.length === 0 ? (
            <p className="empty">没有找到与“{query}”相关的主题或资料</p>
          ) : (
            hits.map((hit, i) => (
              <button
                key={hit.kind + ':' + (hit.itemId ?? hit.nodeId) + ':' + hit.detail}
                className={'hit' + (i === active ? ' active' : '')}
                data-testid="search-hit"
                data-kind={hit.kind}
                data-node-id={hit.nodeId}
                data-item-id={hit.itemId}
                onClick={() => openHit(hit)}
                onMouseEnter={() => setActive(i)}
              >
                <Icon name={hit.kind === 'topic' ? 'text' : 'file'} size={18} />
                <span className="hit-main">
                  <span className="hit-title">
                    {hit.title}
                    {hit.inTrash && <span className="chip warn">在回收站中</span>}
                    {hit.kind === 'item' && <span className="chip">资料</span>}
                  </span>
                  {hit.detail && <span className="hit-detail">{hit.detail}</span>}
                  <span className="hit-path">{hit.path.join(' › ')}</span>
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
