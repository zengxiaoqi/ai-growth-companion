/* eslint-disable */
// 自动生成，请勿手改。来源：src/video-remotion/src/stage/count-layout.ts
// 重生成：cd src/backend && npm run sync:three-stage
/**
 * 数量布局（纯函数）：N 个同类主体在单位空间里的槽位。
 *
 * 只共享**布局参数**，不共享 JSX：ActionScene 投影到屏幕像素，动态舞台的
 * Puppet2D 投影到世界坐标，两边各自画。共享组件会让一边的坐标系绑架另一边。
 *
 * 槽位坐标是 0..1（中心点），渲染器乘上自己的可用宽高。排列规则：
 * ≤5 单行，>5 两行且上行多一个；cols/rows 一并返回，渲染器用
 * min(可用宽/cols, 可用高/rows) 算单元尺寸，不需要自己再推一遍列数。
 */

export type CountSlot = {
  /** 中心点，0..1（相对可用区域） */
  x: number;
  y: number;
};

export type CountLayout = {
  cols: number;
  rows: number;
  slots: CountSlot[];
};

export function countLayout(count: number): CountLayout {
  const n = Math.max(1, Math.min(10, Math.round(Number(count) || 1)));
  if (n === 1) return { cols: 1, rows: 1, slots: [{ x: 0.5, y: 0.5 }] };
  const rows = n > 5 ? 2 : 1;
  const cols = rows === 2 ? Math.ceil(n / 2) : n;
  const slots: CountSlot[] = [];
  for (let i = 0; i < n; i += 1) {
    const row = rows === 2 ? (i < cols ? 0 : 1) : 0;
    const col = rows === 2 ? (i < cols ? i : i - cols) : i;
    const rowCount = rows === 2 ? (row === 0 ? cols : n - cols) : n;
    slots.push({
      x: (col + 0.5) / cols + ((cols - rowCount) / cols) * 0.5,
      y: rows === 1 ? 0.5 : (row + 0.5) / rows,
    });
  }
  return { cols, rows, slots };
}