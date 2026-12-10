
// 主题的右键菜单。

import { useKb } from '../store';
import { ContextMenu, type MenuItem } from './Common';

export function NodeMenu() {
  const menu = useKb((s) => s.menu);
  const index = useKb((s) => s.index);
  const snapshot = useKb((s) => s.snapshot);
  const collapsed = useKb((s) => s.collapsed);
  if (!menu || !index || !snapshot) return null;
  const node = index.byId.get(menu.nodeId);
  if (!node) return null;
  const s = useKb.getState();
  const inTrash = index.branch.get(node.id)?.kind === 'trash';
  const isRoot = node.placement.kind === 'root';
  const hasChildren = (index.children.get(node.id)?.length ?? 0) > 0;
  const items: MenuItem[] = [];
  if (!inTrash) {
    items.push({ label: '设为中心', icon: 'fit', run: () => s.focus(node.id) });
    items.push({ separator: true });
    items.push({
      label: '新增子主题',
      icon: 'plus',
      run: () => {
        s.select(node.id);
        s.startDraft('child');
      },
    });
    items.push({
      label: '新增纯文字子主题',
      icon: 'text',
      run: () => {
        s.select(node.id);
        s.startDraft('text-child');
      },
    });
    if (!isRoot) {
      items.push({
        label: '新增同级主题',
        icon: 'plus',
        run: () => {
          s.select(node.id);
          s.startDraft('sibling');
        },
      });
    }
  }
  items.push({ label: '重命名', icon: 'pencil', run: () => s.startRename(node.id) });
  if (!inTrash && hasChildren) {
    items.push({ label: collapsed.includes(node.id) ? '展开下级' : '折叠下级', icon: collapsed.includes(node.id) ? 'chevronDown' : 'chevronUp', run: () => s.toggleCollapse(node.id) });
  }
  if (!inTrash && node.storageType === 'text') {
    items.push({ label: '建立资料目录', icon: 'folder', run: () => void s.convertToFolder(node.id) });
  }
  if (node.storageType === 'folder' && node.folder) {
    items.push({
      label: '在文件管理器中显示',
      icon: 'folderOpen',
      run: () => {
        if (
          (index.problemsByNode.get(node.id) ?? []).some(
            (p) => p.code === 'folder-missing' || p.code === 'folder-outside' || (p.code === 'folder-ambiguous' && p.severity === 'error'),
          )
        ) {
          s.toast('info', '目录不存在，请先在“体检”中重新定位');
          return;
        }
        void window.kb.reveal(snapshot.rootDir + '/' + (node.folder as string)).catch((e) => s.toast('error', e instanceof Error ? e.message : String(e)));
      },
    });
  }
  items.push({ label: '关联主题…', icon: 'link', run: () => s.setDialog({ kind: 'link', nodeId: node.id }) });
  if (!inTrash && !isRoot) {
    items.push({ separator: true });
    items.push({ label: '移入回收站', icon: 'trash', danger: true, run: () => void s.trashNode(node.id) });
  }
  return <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => s.setMenu(null)} testId="node-menu" />;
}
