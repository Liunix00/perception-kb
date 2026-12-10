
// 欢迎页：新建或打开知识库，以及最近打开过的库。

import { useKb } from '../store';
import { formatTime } from './Common';
import { Icon } from './icons';

export function Welcome() {
  const recent = useKb((s) => s.recent);
  const s = useKb.getState();
  return (
    <div className="welcome" data-testid="welcome">
      <div className="welcome-card">
        <div className="welcome-logo">
          <Icon name="library" size={34} />
        </div>
        <h1>感知面试知识库</h1>
        <p className="lead">把一个问题、理解它需要的概念，以及支撑回答的论文、代码和案例放在一起。</p>
        <div className="welcome-actions">
          <button className="primary" onClick={() => void s.newLibrary()} data-testid="new-library">
            新建知识库
          </button>
          <button onClick={() => void s.openLibrary()} data-testid="open-library">
            打开知识库
          </button>
        </div>
        <h2>最近打开</h2>
        {recent.length === 0 ? (
          <p className="empty">还没有打开过知识库。新建时选择一个空目录即可，库内文件都是普通的 JSON、Markdown 和原始资料。</p>
        ) : (
          <ul className="recent" data-testid="recent-list">
            {recent.map((r) => (
              <li key={r.dir}>
                <button className="recent-open" onClick={() => void s.openLibraryDir(r.dir)}>
                  <Icon name="library" />
                  <span className="recent-main">
                    <span className="recent-name">{r.name}</span>
                    <span className="recent-dir">{r.dir}</span>
                  </span>
                  <span className="recent-time">{formatTime(r.lastOpened)}</span>
                </button>
                <button className="icon-btn" title="从列表中移除" onClick={() => void s.forgetRecent(r.dir)} aria-label="从列表中移除">
                  <Icon name="close" size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="fine">知识库是一个普通目录：可以直接用 Git 交接，也可以随时在文件管理器里处理原文件。</p>
      </div>
    </div>
  );
}
