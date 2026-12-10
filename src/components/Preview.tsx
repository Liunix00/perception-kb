
// 右侧预览：PDF（pdf.js）、图片、文本、音视频；其他格式交给系统默认程序。

import { useEffect, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { errMsg } from '../api';
import { useKb, type PreviewTarget } from '../store';
import { Icon } from './icons';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

type PreviewKind = 'pdf' | 'image' | 'text' | 'video' | 'audio' | 'external' | 'none';

const IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico'];
const VIDEO = ['mp4', 'webm', 'mov'];
const AUDIO = ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac'];
const TEXT = [
  'txt', 'md', 'markdown', 'rst', 'log', 'csv', 'tsv', 'json', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'xml', 'html', 'css',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'c', 'h', 'cpp', 'hpp', 'cc', 'java', 'go', 'rs', 'sh', 'bat', 'ps1',
  'cmake', 'make', 'mk', 'sql', 'r', 'm', 'cu', 'proto', 'diff', 'patch',
];

function kindOf(target: PreviewTarget): PreviewKind {
  if (!target.url) return 'none';
  if (!target.abs) return 'external';
  const ext = target.abs.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'pdf') return 'pdf';
  if (IMAGE.includes(ext)) return 'image';
  if (VIDEO.includes(ext)) return 'video';
  if (AUDIO.includes(ext)) return 'audio';
  if (TEXT.includes(ext)) return 'text';
  return 'none';
}

export function Preview({ target, onRecord }: { target: PreviewTarget; onRecord?: (text: string) => void }) {
  const kind = kindOf(target);
  const url = target.url as string;
  const open = (): void => {
    const p = target.abs ? window.kb.openPath(target.abs) : window.kb.openExternal(url);
    void p.catch((e) => useKb.getState().toast('error', errMsg(e)));
  };
  switch (kind) {
    case 'pdf':
      return <PdfPreview url={url} onRecord={target.locator === 'page' ? onRecord : undefined} />;
    case 'image':
      return (
        <div className="pv-scroll">
          <img className="pv-image" src={url} alt={target.name} />
        </div>
      );
    case 'text':
      return <TextPreview url={url} />;
    case 'video':
      return <MediaPreview url={url} kind="video" onRecord={target.locator === 'time' ? onRecord : undefined} />;
    case 'audio':
      return <MediaPreview url={url} kind="audio" onRecord={target.locator === 'time' ? onRecord : undefined} />;
    case 'external':
      return (
        <div className="pv-none">
          <Icon name="external" size={30} />
          <p>外部链接</p>
          <code>{url}</code>
          <button onClick={open}>在浏览器中打开</button>
        </div>
      );
    default:
      return (
        <div className="pv-none">
          <Icon name="file" size={30} />
          <p>此格式不支持预览</p>
          <button onClick={open}>用系统默认程序打开</button>
        </div>
      );
  }
}

function TextPreview({ url }: { url: string }) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'ok'; text: string; truncated: boolean }>({ status: 'loading' });
  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    fetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error('读取失败（' + res.status + '）');
        const text = await res.text();
        if (cancelled) return;
        const limit = 1_500_000;
        setState({ status: 'ok', text: text.slice(0, limit), truncated: text.length > limit });
      })
      .catch((e) => {
        if (!cancelled) setState({ status: 'error', message: errMsg(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [url]);
  if (state.status === 'loading') return <p className="muted pad">正在读取…</p>;
  if (state.status === 'error') return <p className="banner error">{state.message}</p>;
  return (
    <div className="pv-scroll">
      <pre className="pv-text" data-testid="preview-text">
        {state.text}
      </pre>
      {state.truncated && <p className="muted pad">文件较大，只显示前 1.5 MB。</p>}
    </div>
  );
}

function MediaPreview({ url, kind, onRecord }: { url: string; kind: 'video' | 'audio'; onRecord?: (text: string) => void }) {
  const ref = useRef<HTMLMediaElement>(null);
  const record = (): void => {
    const t = ref.current?.currentTime ?? 0;
    const m = Math.floor(t / 60);
    const sec = Math.floor(t % 60);
    onRecord?.(m + ':' + String(sec).padStart(2, '0'));
  };
  return (
    <div className="pv-media-wrap">
      {kind === 'video' ? <video className="pv-media" src={url} controls ref={ref as React.RefObject<HTMLVideoElement>} /> : <audio className="pv-media" src={url} controls ref={ref as React.RefObject<HTMLAudioElement>} />}
      {onRecord && (
        <button className="small" onClick={record} data-testid="record-time">
          <Icon name="pin" /> 记下当前时间点
        </button>
      )}
    </div>
  );
}

function PdfPreview({ url, onRecord }: { url: string; onRecord?: (text: string) => void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [zoom, setZoom] = useState<number | null>(null);
  const [fitScale, setFitScale] = useState(1);
  const [width, setWidth] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pageText, setPageText] = useState('1');

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setDoc(null);
    setError(null);
    setPage(1);
    setPageText('1');
    setPages(0);
    setZoom(null);
    const task = pdfjs.getDocument({ url, cMapUrl: 'cmaps/', cMapPacked: true, standardFontDataUrl: 'standard_fonts/' });
    task.promise
      .then((d) => {
        if (cancelled) return;
        setDoc(d);
        setPages(d.numPages);
      })
      .catch((e) => {
        if (!cancelled) setError(errMsg(e));
      });
    // 销毁加载任务会一并关闭文档与 Worker。
    return () => {
      cancelled = true;
      void task.destroy();
    };
  }, [url]);

  useEffect(() => {
    if (!doc || !canvasRef.current || width === 0) return;
    let cancelled = false;
    let renderTask: pdfjs.RenderTask | null = null;
    (async () => {
      const p = await doc.getPage(page);
      if (cancelled) return;
      const base = p.getViewport({ scale: 1 });
      const fit = Math.min((width - 24) / base.width, 2.5);
      setFitScale(fit);
      const scale = zoom ?? fit;
      const dpr = window.devicePixelRatio || 1;
      const viewport = p.getViewport({ scale: scale * dpr });
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = Math.floor(viewport.width / dpr) + 'px';
      canvas.style.height = Math.floor(viewport.height / dpr) + 'px';
      renderTask = p.render({ canvas, viewport });
      await renderTask.promise;
    })().catch((e) => {
      if (!cancelled && (e as { name?: string })?.name !== 'RenderingCancelledException') setError(errMsg(e));
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, page, zoom, width]);

  const go = (n: number): void => {
    const next = Math.max(1, Math.min(pages || 1, n));
    setPage(next);
    setPageText(String(next));
  };

  if (error) return <p className="banner error">无法打开 PDF：{error.replace(/\s+while retrieving\s+\S+/, '')}</p>;
  return (
    <div className="pv-pdf" data-testid="preview-pdf">
      <div className="pv-toolbar">
        <button className="icon-btn" disabled={page <= 1} onClick={() => go(page - 1)} aria-label="上一页" data-testid="pdf-prev">
          <Icon name="chevronRight" className="flip" />
        </button>
        <input
          className="page-input"
          value={pageText}
          aria-label="页码"
          data-testid="pdf-page"
          onChange={(e) => setPageText(e.target.value)}
          onBlur={() => go(Number(pageText) || page)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') go(Number(pageText) || page);
          }}
        />
        <span className="muted">/ {pages || '…'}</span>
        <button className="icon-btn" disabled={page >= pages} onClick={() => go(page + 1)} aria-label="下一页" data-testid="pdf-next">
          <Icon name="chevronRight" />
        </button>
        <span className="grow" />
        <button className="icon-btn" onClick={() => setZoom((z) => Math.max(0.3, (z ?? fitScale) / 1.2))} aria-label="缩小">
          <Icon name="minus" />
        </button>
        <button className="zoom-label" onClick={() => setZoom(null)} title="适应宽度">
          {zoom === null ? '适应' : Math.round(zoom * 100) + '%'}
        </button>
        <button className="icon-btn" onClick={() => setZoom((z) => Math.min(4, (z ?? fitScale) * 1.2))} aria-label="放大">
          <Icon name="plus" />
        </button>
        {onRecord && (
          <button className="small" onClick={() => onRecord('第 ' + page + ' 页')} data-testid="record-page" title="把当前页码记入出处的定位字段">
            <Icon name="pin" /> 记下页码
          </button>
        )}
      </div>
      <div className="pv-scroll" ref={wrapRef}>
        <canvas ref={canvasRef} className="pv-canvas" data-testid="pdf-canvas" />
        {!doc && <p className="muted pad">正在打开 PDF…</p>}
      </div>
    </div>
  );
}
