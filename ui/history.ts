import type { HistoryPoint } from "./shared.ts";

const FIELDS = [
  "t", "cpuUser", "cpuSys", "memPress", "memUsed", "gpu",
  "diskR", "diskW", "netRx", "netTx",
] as const;

/** 页面最多留这么多点（同插件命令那边的 MAX_HISTORY_POINTS） */
export const PAGE_HISTORY_CAP = 400;

/** 命令 history 回的整段历史：只接受完整、有限、非负的点，按时间排好的 */
export function readHistory(raw: unknown): HistoryPoint[] | undefined {
  if (!Array.isArray(raw) || raw.length > PAGE_HISTORY_CAP) return undefined;
  const ok = raw.every((point) =>
    typeof point === "object" && point !== null && FIELDS.every((key) =>
      typeof point[key] === "number" && Number.isFinite(point[key]) && point[key] >= 0,
    ));
  if (!ok) return undefined;
  const list = raw as HistoryPoint[];
  return list.every((p, i) => i === 0 || p.t >= list[i - 1]!.t) ? list : undefined;
}

/** 命令那边的历史为底，接上页面在它之后自己收到的点（回复晚到时不丢点、不重复） */
export function mergeHistory(
  base: readonly HistoryPoint[],
  local: readonly HistoryPoint[],
  cap = PAGE_HISTORY_CAP,
): HistoryPoint[] {
  const last = base.at(-1)?.t ?? -Infinity;
  return [...base, ...local.filter((p) => p.t > last)].slice(-cap);
}
