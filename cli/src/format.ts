// AI 摘要五段格式与「导读与结论」格式的检查。结构问题算错误，风格问题只算警告。

export const SUMMARY_LABELS = ['【是什么】', '【解决什么】', '【能回答什么】', '【写了什么】', '【启示与边界】'] as const;
export const SUMMARY_MAX_CHARS = 300;

export const GUIDE_FILE_NAME = '00-导读与结论.md';
export const GUIDE_TITLE = '导读与结论';
export const GUIDE_SECTIONS = ['一句话结论', '主题地图', '核心结论', '判别与边界', '开放问题与下一步', '来源清单', '生成信息'] as const;
export const GUIDE_MAX_LINES = 80;

export interface FormatIssue {
  code: string;
  message: string;
  field: string;
}

export interface FormatCheck {
  errors: FormatIssue[];
  warnings: FormatIssue[];
}

function countSentences(text: string): number {
  const hits = text.match(/[。！？!?]/g);
  return hits ? hits.length : 0;
}

/** 【能回答什么】的列点数量：认常见项目符号、编号，也认分号并列。 */
function countPoints(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  const bullets = t
    .split(/(?:\s*[·•・*]\s+|\s*[-–—]\s+|\s*\d+[.)、]\s*|\s*[①②③④⑤⑥⑦⑧⑨⑩]\s*)/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (bullets.length > 1) return bullets.length;
  const semis = t
    .split(/[;；]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (semis.length > 1) return semis.length;
  return 1;
}

/** 五段格式：齐全、顺序、每段非空、总长是结构；句数与列点数是风格。 */
export function validateAiSummary(text: string): FormatCheck {
  const errors: FormatIssue[] = [];
  const warnings: FormatIssue[] = [];
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value) {
    errors.push({ code: 'summary-empty', message: 'aiSummary 不能为空', field: 'aiSummary' });
    return { errors, warnings };
  }

  const positions: { label: string; index: number }[] = [];
  for (const label of SUMMARY_LABELS) {
    const first = value.indexOf(label);
    const count = value.split(label).length - 1;
    if (first < 0) {
      errors.push({ code: 'summary-section-missing', message: `aiSummary 缺少「${label}」段`, field: 'aiSummary' });
      continue;
    }
    if (count > 1) {
      errors.push({ code: 'summary-section-duplicate', message: `aiSummary 的「${label}」段出现了 ${count} 次`, field: 'aiSummary' });
      continue;
    }
    positions.push({ label, index: first });
  }
  if (errors.length) return { errors, warnings };

  for (let i = 1; i < positions.length; i += 1) {
    if (positions[i].index < positions[i - 1].index) {
      errors.push({
        code: 'summary-section-order',
        message: 'aiSummary 五段顺序必须是：' + SUMMARY_LABELS.join(''),
        field: 'aiSummary',
      });
      break;
    }
  }
  if (errors.length) return { errors, warnings };

  const segments = positions.map((p, i) => {
    const start = p.index + p.label.length;
    const end = i + 1 < positions.length ? positions[i + 1].index : value.length;
    return { label: p.label, text: value.slice(start, end).trim() };
  });
  for (const s of segments) {
    if (!s.text) errors.push({ code: 'summary-section-empty', message: `aiSummary 的「${s.label}」段没有内容`, field: 'aiSummary' });
  }
  const total = Array.from(value).length;
  if (total > SUMMARY_MAX_CHARS) {
    errors.push({ code: 'summary-too-long', message: `aiSummary 共 ${total} 字，超过 ${SUMMARY_MAX_CHARS} 字上限`, field: 'aiSummary' });
  }
  if (errors.length) return { errors, warnings };

  for (const s of segments) {
    const sentences = countSentences(s.text);
    if (sentences > 2) {
      warnings.push({ code: 'summary-too-many-sentences', message: `「${s.label}」段有 ${sentences} 句，超过两句`, field: 'aiSummary' });
    }
  }
  const points = countPoints(segments[2].text);
  if (points < 2 || points > 3) {
    warnings.push({
      code: 'summary-points',
      message: `「【能回答什么】」应列 2–3 点，当前识别到 ${points} 点`,
      field: 'aiSummary',
    });
  }
  return { errors, warnings };
}

export interface GuideSection {
  name: string;
  heading: string;
  /** 标题所在行（从 1 开始）。 */
  line: number;
  text: string;
}

export interface GuideDoc {
  /** 正文里第一个 Markdown 标题；没有则为 null。 */
  title: string | null;
  sections: GuideSection[];
  missing: string[];
  duplicate: string[];
  lineCount: number;
}

const NUMBERING = /^\s*(?:[0-9]+[.)、]|[（(][0-9]+[)）]|[一二三四五六七八九十]+[、.])\s*/;

/** 一行是否像章节标题：Markdown 标题、整行加粗，或带编号的短行。 */
function headingCandidate(line: string): string | null {
  const raw = line.trim();
  if (!raw) return null;
  const md = /^#{1,6}\s*(.+?)\s*$/.exec(raw);
  if (md) return md[1];
  const bold = /^(\*\*|__)\s*(.+?)\s*\1$/.exec(raw);
  if (bold) return bold[2];
  if (NUMBERING.test(raw)) {
    const rest = raw.replace(NUMBERING, '').trim();
    if (rest && Array.from(rest).length <= 40) return rest;
  }
  return null;
}

function normalizeHeading(text: string): string {
  return text
    .replace(/^[\s*_#>`]+/, '')
    .replace(/[\s*_`]+$/, '')
    .replace(NUMBERING, '')
    .replace(/[：:]\s*$/, '')
    .trim();
}

export function parseGuide(text: string): GuideDoc {
  const normalized = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  const lines = normalized.split('\n');
  const found: { name: string; heading: string; line: number }[] = [];
  let title: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const candidate = headingCandidate(lines[i]);
    if (candidate === null) continue;
    const md = /^#{1,6}\s*(.+?)\s*$/.exec(lines[i].trim());
    if (title === null && md) title = md[1].trim();
    const cleaned = normalizeHeading(candidate);
    if (!cleaned || Array.from(cleaned).length > 40) continue;
    for (const name of GUIDE_SECTIONS) {
      if (cleaned === name || cleaned.startsWith(name)) {
        found.push({ name, heading: lines[i].trim(), line: i });
        break;
      }
    }
  }

  const sections: GuideSection[] = found.map((f, idx) => {
    const end = idx + 1 < found.length ? found[idx + 1].line : lines.length;
    const body = lines
      .slice(f.line + 1, end)
      .join('\n')
      .replace(/\s+$/, '');
    return { name: f.name, heading: f.heading, line: f.line + 1, text: body };
  });
  const names = found.map((f) => f.name);
  return {
    title,
    sections,
    missing: GUIDE_SECTIONS.filter((s) => !names.includes(s)),
    duplicate: GUIDE_SECTIONS.filter((s) => names.filter((n) => n === s).length > 1),
    lineCount: lines.length,
  };
}

export function guideSectionText(doc: GuideDoc, name: string): string | null {
  return doc.sections.find((s) => s.name === name)?.text ?? null;
}

export function isGuideFileName(name: string): boolean {
  return name === GUIDE_FILE_NAME;
}

/** 导读与结论：条目标题与七节齐全是结构；正文标题与篇幅是风格。 */
export function validateGuide(text: string, itemTitle: string): FormatCheck {
  const errors: FormatIssue[] = [];
  const warnings: FormatIssue[] = [];
  if (itemTitle.trim() !== GUIDE_TITLE) {
    errors.push({
      code: 'guide-title',
      message: `导读与结论的标题必须是「${GUIDE_TITLE}」，当前为「${itemTitle}」`,
      field: 'title',
    });
  }
  const doc = parseGuide(text);
  if (doc.missing.length) {
    errors.push({ code: 'guide-sections-missing', message: '导读与结论缺少章节：' + doc.missing.join('、'), field: 'content' });
  }
  if (doc.duplicate.length) {
    errors.push({ code: 'guide-sections-duplicate', message: '导读与结论的章节重复：' + doc.duplicate.join('、'), field: 'content' });
  }
  if (doc.title && doc.title.trim() !== GUIDE_TITLE) {
    warnings.push({
      code: 'guide-doc-title',
      message: `导读正文的首个标题是「${doc.title}」，建议写成「${GUIDE_TITLE}」`,
      field: 'content',
    });
  }
  if (doc.lineCount > GUIDE_MAX_LINES) {
    warnings.push({
      code: 'guide-too-long',
      message: `导读与结论共 ${doc.lineCount} 行，超过 ${GUIDE_MAX_LINES} 行`,
      field: 'content',
    });
  }
  return { errors, warnings };
}

/** 去掉行首的项目符号或编号。 */
export function stripListMarker(line: string): string {
  return line
    .replace(/^\s*(?:[-*+·•・]|\d+[.)、]|[①②③④⑤⑥⑦⑧⑨⑩])\s*/, '')
    .trim();
}
