
// 通用控件：弹窗、提示条、右键菜单、可编辑文本框。

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isComposing } from '../api';
import { useKb } from '../store';
import { Icon } from './icons';

export function Modal({ title, onClose, children, width = 520, testId }: { title: string; onClose: () => void; children: ReactNode; width?: number; testId?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width }} role="dialog" aria-modal="true" data-testid={testId}>
        <header>
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <Icon name="close" />
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useKb((s) => s.toasts);
  const dismiss = useKb((s) => s.dismissToast);
  useEffect(() => {
    const timers = toasts.map((t) => setTimeout(() => dismiss(t.id), t.kind === 'error' ? 8000 : 4500));
    return () => timers.forEach(clearTimeout);
  }, [toasts, dismiss]);
  if (!toasts.length) return null;
  return (
    <div className="toasts" data-testid="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={'toast ' + t.kind} role="status">
          <span>{t.text}</span>
          {t.action && (
            <button
              onClick={() => {
                dismiss(t.id);
                t.action?.run();
              }}
            >
              {t.action.label}
            </button>
          )}
          <button className="icon-btn" onClick={() => dismiss(t.id)} aria-label="关闭提示">
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

export interface MenuItem {
  label?: string;
  icon?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  run?: () => void;
}

export function ContextMenu({ x, y, items, onClose, testId }: { x: number; y: number; items: MenuItem[]; onClose: () => void; testId?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);
  const left = Math.max(8, Math.min(x, window.innerWidth - 232));
  const top = Math.max(8, Math.min(y, window.innerHeight - items.length * 34 - 20));
  return (
    <div className="ctx" ref={ref} style={{ left, top }} role="menu" data-testid={testId}>
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="ctx-sep" />
        ) : (
          <button
            key={i}
            role="menuitem"
            className={it.danger ? 'danger' : undefined}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.run?.();
            }}
          >
            {it.icon && <Icon name={it.icon} />}
            <span>{it.label}</span>
          </button>
        ),
      )}
    </div>
  );
}

/** 失焦即保存的文本框：Ctrl+Enter 保存，Esc 放弃修改。 */
export function EditableText({
  value,
  placeholder,
  onSave,
  rows = 2,
  autoFocus,
  ariaLabel,
  testId,
}: {
  value: string;
  placeholder?: string;
  onSave: (next: string) => void;
  rows?: number;
  autoFocus?: boolean;
  ariaLabel?: string;
  testId?: string;
}) {
  const [text, setText] = useState(value);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    setText(value);
    setDirty(false);
  }, [value]);
  const commit = (): void => {
    if (dirty && text !== value) onSave(text);
    setDirty(false);
  };
  return (
    <textarea
      className="editable"
      value={text}
      rows={rows}
      placeholder={placeholder}
      aria-label={ariaLabel}
      data-testid={testId}
      autoFocus={autoFocus}
      onChange={(e) => {
        setText(e.target.value);
        setDirty(true);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (isComposing(e.nativeEvent)) return;
        if (e.key === 'Escape') {
          setText(value);
          setDirty(false);
          e.currentTarget.blur();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  );
}

/** 失焦即保存的单行输入框：Enter 保存，Esc 放弃。 */
export function EditableLine({ value, placeholder, onSave, ariaLabel, testId }: { value: string; placeholder?: string; onSave: (next: string) => void; ariaLabel?: string; testId?: string }) {
  const [text, setText] = useState(value);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    setText(value);
    setDirty(false);
  }, [value]);
  const commit = (): void => {
    if (dirty && text !== value) onSave(text);
    setDirty(false);
  };
  return (
    <input
      className="editable-line"
      value={text}
      placeholder={placeholder}
      aria-label={ariaLabel}
      data-testid={testId}
      onChange={(e) => {
        setText(e.target.value);
        setDirty(true);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (isComposing(e.nativeEvent)) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          setText(value);
          setDirty(false);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export function formatBytes(n: number | undefined): string {
  if (n === undefined) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
