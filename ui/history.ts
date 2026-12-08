import type { HistoryPoint } from "./shared.ts";

const FIELDS = [
  "t", "cpuUser", "cpuSys", "memPress", "memUsed", "gpu",
  "diskR", "diskW", "netRx", "netTx",
] as const;

export interface HistoryChunk {
  seq: number;
  index: number;
  total: number;
  points: HistoryPoint[];
}

/** 每条广播最多 100 点；只接受完整、有限、非负的历史点。 */
export function isSharedHistory(raw: unknown): raw is HistoryChunk {
  if (typeof raw !== "object" || raw === null) return false;
  const r = raw as HistoryChunk;
  return Number.isSafeInteger(r.seq) && r.seq > 0 &&
    Number.isInteger(r.total) && r.total >= 1 && r.total <= 4 &&
    Number.isInteger(r.index) && r.index >= 0 && r.index < r.total &&
    Array.isArray(r.points) && r.points.length <= 100 && r.points.every((point) =>
      typeof point === "object" && point !== null && FIELDS.every((key) =>
        typeof point[key] === "number" && Number.isFinite(point[key]) && point[key] >= 0,
      ),
    );
}

/** 只有第 0 段能开新回复；重复段不计数，旧回复不能覆盖新回复。 */
export function createHistoryAssembler(): (raw: unknown) => HistoryPoint[] | undefined {
  let seq = 0;
  let total = 0;
  let complete = false;
  let chunks = new Map<number, HistoryPoint[]>();
  return (raw) => {
    if (!isSharedHistory(raw)) return undefined;
    if (raw.index === 0 && raw.seq > seq) {
      seq = raw.seq;
      total = raw.total;
      complete = false;
      chunks = new Map();
    }
    if (raw.seq !== seq || raw.total !== total || complete) return undefined;
    chunks.set(raw.index, raw.points);
    if (chunks.size !== total) return undefined;
    complete = true;
    return Array.from({ length: total }, (_, index) => chunks.get(index)!).flat();
  };
}
