import type { PageContext } from "./context.ts";
import { createHistoryAssembler } from "./history.ts";
import type { HistoryPoint, Snapshot } from "./shared.ts";

/** 页面只在可见时订阅；代次隔离隐藏前尚未返回的补帧。 */
export function watchPage(
  ctx: PageContext,
  receive: (snapshot: Snapshot) => void,
  visibility: (visible: boolean) => void,
  receiveHistory?: (history: HistoryPoint[]) => void,
  doc: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener"> = document,
): () => void {
  let visible: boolean | undefined;
  let generation = 0;
  let stopped = false;
  let unsubscribe: (() => void) | undefined;
  const shared = !!(ctx.broadcast && ctx.onMessage && receiveHistory);
  let historyTimer: ReturnType<typeof setTimeout> | undefined;
  let historyEpoch = 0;
  const assemble = createHistoryAssembler();
  const readCachedHistory = async (epoch: number) => {
    const raw = await ctx.cache.read("history").catch(() => null);
    if (!stopped && epoch === historyEpoch && Array.isArray(raw)) {
      receiveHistory!(raw.filter((p): p is HistoryPoint => typeof p === "object" && p !== null));
    }
  };
  const offHistory = shared ? ctx.onMessage!("history", (raw) => {
    if (stopped) return;
    const history = assemble(raw);
    if (history === undefined) return;
    clearTimeout(historyTimer);
    ++historyEpoch;
    receiveHistory!(history);
  }) : undefined;
  const requestHistory = () => {
    if (!shared) return;
    clearTimeout(historyTimer);
    const epoch = ++historyEpoch;
    historyTimer = setTimeout(() => { void readCachedHistory(epoch); }, 3000);
    void ctx.broadcast!("history.request", null).catch(() => {});
  };
  // 必须先订消息再请求，即使页面启动时隐藏也恢复历史。
  requestHistory();
  let cacheReady = !receiveHistory || shared;
  const startSnapshots = () => {
    const current = generation;
    const accept = (snapshot: Snapshot) => {
      if (!stopped && visible && current === generation) receive(snapshot);
    };
    unsubscribe = ctx.system.onSnapshot(accept);
    void ctx.system.snapshot().then(accept).catch(() => {});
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
    if (cacheReady) startSnapshots();
  };
  const fromDocument = () => setVisible(doc.visibilityState !== "hidden");
  const offVisibility = ctx.ui?.onVisibility
    ? ctx.ui.onVisibility(setVisible)
    : (doc.addEventListener("visibilitychange", fromDocument),
      () => doc.removeEventListener("visibilitychange", fromDocument));
  setVisible(ctx.ui?.onVisibility && ctx.ui.visible
    ? ctx.ui.visible() : doc.visibilityState !== "hidden");

  if (receiveHistory && !shared) {
    // 老宿主仍先恢复缓存，再接快照，避免慢缓存覆盖刚追加的数据。
    void readCachedHistory(historyEpoch).then(() => {
      if (stopped) return;
      cacheReady = true;
      if (visible) startSnapshots();
    });
  }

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
