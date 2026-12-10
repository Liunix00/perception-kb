
// 分支色：一级主题（总根的直接子主题）各占一个调色板序号，后代沿用。
// 序号记在节点记录的 branchColor 里，所以增删或移动一级主题不会改变其他分支的颜色。

export function isBranchColor(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1_000_000;
}

/**
 * 有效颜色：按 ID 顺序处理一级主题；已记录且未被占用的颜色优先，
 * 未记录或冲突的取最小的空闲序号。只用于显示与分配，不写盘。
 */
export function effectiveBranchColors(kids: readonly string[], stored: (id: string) => number | null | undefined): Map<string, number> {
  const out = new Map<string, number>();
  const used = new Set<number>();
  const smallestFree = (): number => {
    let c = 0;
    while (used.has(c)) c += 1;
    return c;
  };
  for (const id of [...kids].sort()) {
    const c = stored(id);
    const pick = isBranchColor(c) && !used.has(c) ? c : smallestFree();
    used.add(pick);
    out.set(id, pick);
  }
  return out;
}

/** 新成为一级主题时该用的颜色：沿用自己原来的颜色（若未被占用），否则取最小的空闲序号。 */
export function nextBranchColor(kids: readonly string[], stored: (id: string) => number | null | undefined, selfId: string): number {
  const taken = new Set(effectiveBranchColors(kids.filter((id) => id !== selfId), stored).values());
  const own = stored(selfId);
  if (isBranchColor(own) && !taken.has(own)) return own;
  let c = 0;
  while (taken.has(c)) c += 1;
  return c;
}
