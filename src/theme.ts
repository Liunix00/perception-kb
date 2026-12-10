
// 分支配色：一级主题各用一种可辨认的颜色，层级越深底色越浅。

import type { NodeIndex } from './model';

export interface BranchColor {
  main: string;
  /** 视图深度 1、2、≥3 的底色。 */
  tints: [string, string, string];
}

export const PALETTE: BranchColor[] = [
  { main: '#2563eb', tints: ['#dbe7ff', '#eaf1ff', '#f6f9ff'] },
  { main: '#059669', tints: ['#d2f3e3', '#e6f8ee', '#f4fcf8'] },
  { main: '#d97706', tints: ['#fde8c2', '#fef3de', '#fffaf1'] },
  { main: '#dc2626', tints: ['#fdd8d8', '#fee9e9', '#fff5f5'] },
  { main: '#7c3aed', tints: ['#e7ddff', '#f1ebff', '#f9f6ff'] },
  { main: '#0891b2', tints: ['#cdeff6', '#e3f7fb', '#f3fbfd'] },
  { main: '#db2777', tints: ['#fbd6e7', '#fde8f1', '#fef5f9'] },
  { main: '#65a30d', tints: ['#e2f2c6', '#eef8db', '#f7fcee'] },
  { main: '#ea580c', tints: ['#fddbc4', '#feeadb', '#fff5ee'] },
  { main: '#4f46e5', tints: ['#e0e0ff', '#ededff', '#f7f7ff'] },
  { main: '#0d9488', tints: ['#cdefe9', '#e2f7f3', '#f2fbfa'] },
  { main: '#9333ea', tints: ['#efd9ff', '#f6e9ff', '#fbf5ff'] },
];

export const NEUTRAL: BranchColor = { main: '#64748b', tints: ['#e2e8f0', '#eef2f6', '#f8fafc'] };

export function colorOf(index: NodeIndex, nodeId: string): BranchColor {
  const i = index.colorIndex.get(nodeId) ?? -1;
  return i < 0 ? NEUTRAL : PALETTE[i % PALETTE.length];
}

export function tintOf(c: BranchColor, depth: number): string {
  return depth <= 1 ? c.tints[0] : depth === 2 ? c.tints[1] : c.tints[2];
}
