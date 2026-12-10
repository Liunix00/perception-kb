
// 库体检：列出结构与绑定问题，并给出可执行的修复动作。

import type { ReactNode } from 'react';
import { errMsg, kb } from '../api';
import { useKb } from '../store';
import type { Problem } from '../types';
import { Modal } from './Common';
import { Icon } from './icons';

const RANK: Record<string, number> = { error: 0, warning: 1, info: 2 };

export function HealthPanel() {
  const open = useKb((s) => s.healthOpen);
  const snapshot = useKb((s) => s.snapshot);
  const index = useKb((s) => s.index);
  if (!open || !snapshot || !index) return null;
  const s = useKb.getState();
  const problems = [...snapshot.problems].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  const errors = problems.filter((p) => p.severity === 'error').length;
  const warnings = problems.filter((p) => p.severity === 'warning').length;
  const infos = problems.filter((p) => p.severity === 'info').length;
  const h = snapshot.history;
  return (
    <Modal title="库体检" onClose={() => s.setHealthOpen(false)} width={680} testId="health-panel">
      <div className="health-summary">
        <span className={'chip ' + (errors ? 'error' : 'ok')} data-testid="health-errors">
          {errors} 个错误
        </span>
        <span className={'chip ' + (warnings ? 'warn' : 'ok')} data-testid="health-warnings">
          {warnings} 个警告
        </span>
        <span className="chip">{infos} 条提示</span>
        <span className="grow" />
        <button onClick={() => void s.refresh()}>
          <Icon name="refresh" /> 重新检查
        </button>
      </div>
      {snapshot.readOnly && <div className="banner error">库存在结构性问题，已暂停写入。请用 Git 或文本编辑器修复下列错误后重新检查。</div>}
      {problems.length === 0 ? (
        <p className="empty" data-testid="health-empty">
          没有发现问题。
        </p>
      ) : (
        <ul className="problems" data-testid="problem-list">
          {problems.map((p) => (
            <ProblemRow key={p.id} problem={p} />
          ))}
        </ul>
      )}
      <div className="health-foot">
        <span>
          本机撤销历史：{h.undoCount} 条可撤销，{h.redoCount} 条可重做
        </span>
        <button
          disabled={h.undoCount + h.redoCount === 0}
          onClick={() =>
            s.setDialog({
              kind: 'confirm',
              title: '清空本机撤销历史',
              message: '将失去 ' + h.undoCount + ' 步撤销和 ' + h.redoCount + ' 步重做能力。回收站中的分支和库内文件不受影响。',
              confirmLabel: '清空历史',
              danger: true,
              onConfirm: () => void s.clearHistory(),
            })
          }
        >
          清空历史…
        </button>
      </div>
    </Modal>
  );
}

function ProblemRow({ problem: p }: { problem: Problem }) {
  const index = useKb((s) => s.index);
  if (!index) return null;
  const s = useKb.getState();
  const nodeId = p.nodeIds?.[0];
  const node = nodeId ? index.byId.get(nodeId) : undefined;
  const actions: ReactNode[] = [];
  if (nodeId && node) {
    actions.push(
      <button
        key="loc"
        onClick={() => {
          s.setHealthOpen(false);
          s.reveal(nodeId);
        }}
      >
        定位
      </button>,
    );
    if (p.code === 'folder-missing') {
      actions.push(
        <button key="mk" onClick={() => void s.createMissingFolder(nodeId)} data-testid="fix-create-folder">
          新建目录
        </button>,
      );
    }
    if (p.code === 'folder-missing' || p.code === 'folder-ambiguous' || p.code === 'folder-outside') {
      actions.push(
        <button
          key="pick"
          onClick={async () => {
            try {
              const rel = (await kb.pickTopicFolder()) as string | null;
              if (rel) await s.resolveFolder(nodeId, rel);
            } catch (e) {
              s.toast('error', errMsg(e));
            }
          }}
        >
          选择目录…
        </button>,
      );
    }
    if (p.code === 'trash-mismatch' && node.placement.kind === 'trash') {
      actions.push(
        <button key="rep" onClick={() => void s.repairTrashManifest(nodeId)} data-testid="fix-repair-manifest">
          补建回收清单
        </button>,
      );
    }
  }
  for (const c of p.candidates ?? []) {
    actions.push(
      <button key={c.path} data-testid="fix-candidate" onClick={() => nodeId && void s.resolveFolder(nodeId, c.path)}>
        选用 {c.label}
      </button>,
    );
  }
  return (
    <li className={'problem ' + p.severity} data-testid="problem" data-code={p.code}>
      <Icon name={p.severity === 'info' ? 'check' : 'warning'} size={16} />
      <div className="problem-main">
        <div className="problem-msg">{p.message}</div>
        {p.paths && p.paths.length > 0 && <div className="problem-paths">{p.paths.join('　')}</div>}
        {actions.length > 0 && <div className="problem-actions">{actions}</div>}
      </div>
    </li>
  );
}
