import { readSystemSnapshot } from "../src/system/snapshot.ts";
import type { PageContext } from "./context.ts";
import { createHistoryAssembler } from "./history.ts";
import type { HistoryPoint, Snapshot } from "./shared.ts";

/** 页面只在可见时订阅；代次隔离隐藏前尚未返回的补帧。 */
export function watchPage(
  ctx: Pick<PageContext, "call" | "onMessage" | "broadcast" | "ui"> & {
    cache: Pick<PageContext["cache"], "read">;
  },
  receive: (snapshot: Snapshot) => void,
  visibility: (visible: boolean) => void,
  receiveHistory?: (history: HistoryPoint[]) => void,
): () => void {
  let visible: boolean | undefined;
  let generation = 0;
  let stopped = false;
  let unsubscribe: (() => void) | undefined;
  let historyTimer: ReturnType<typeof setTimeout> | undefined;
  let historyEpoch = 0;
  const assemble = createHistoryAssembler();
  const readCachedHistory = async (epoch: number) => {
    const raw = await ctx.cache.read("history").catch(() => null);
    if (!stopped && epoch === historyEpoch && Array.isArray(raw)) {
      receiveHistory!(raw.filter((p): p is HistoryPoint => typeof p === "object" && p !== null));
    }
  };
  const offHistory = receiveHistory ? ctx.onMessage("history", (raw) => {
    if (stopped) return;
    const history = assemble(raw);
    if (history === undefined) return;
    clearTimeout(historyTimer);
    ++historyEpoch;
    receiveHistory!(history);
  }) : undefined;
  const requestHistory = () => {
    if (!receiveHistory) return;
    clearTimeout(historyTimer);
    const epoch = ++historyEpoch;
    historyTimer = setTimeout(() => { void readCachedHistory(epoch); }, 3000);
    void ctx.broadcast("history.request", null).catch(() => {});
  };
  // 必须先订消息再请求，即使页面启动时隐藏也恢复历史。
  requestHistory();
  const startSnapshots = () => {
    const current = generation;
    let pushed = false;
    const accept = (raw: unknown) => {
      if (stopped || !visible || current !== generation) return false;
      const snapshot = readSystemSnapshot(raw);
      if (!snapshot) return false;
      receive(snapshot);
      return true;
    };
    unsubscribe = ctx.onMessage("system.snapshot", (raw) => {
      if (accept(raw)) pushed = true;
    });
    void ctx.call("system.snapshot").then((raw) => {
      if (!pushed) accept(raw);
    }).catch(() => {});
  };

  const setVisible = (next: boolean) => {
    if (stopped || visible === next) return;
    const resuming = visible === false;
    visible = next;
    ++generation;
    unsubscribe?.();
    unsubscribe = undefined;
    visibility(next);
    if (!next) return;
    if (resuming) requestHistory();
    startSnapshots();
  };
  const offVisibility = ctx.ui.onVisibility(setVisible);
  setVisible(ctx.ui.visible());

  return () => {
    stopped = true;
    clearTimeout(historyTimer);
    ++historyEpoch;
    ++generation;
    unsubscribe?.();
    offHistory?.();
    offVisibility();
  };
}
