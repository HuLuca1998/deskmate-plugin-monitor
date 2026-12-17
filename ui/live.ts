import { readSystemSnapshot } from "../src/system/snapshot.ts";
import type { PageContext } from "./context.ts";
import { readHistory } from "./history.ts";
import type { HistoryPoint, Snapshot } from "./shared.ts";

/** 看得见时多久要一份新快照；组件触发器推来的也算，收到任何一份都重新计时 */
export const PAGE_PERIOD_MS = 1500;

/**
 * 页面的实时数据（插件接口 3.0）：插件没有常驻进程，看得见时页面自己定时 ctx.call("sample")，
 * 组件露着时命令推来的 system.snapshot 也收；看不见就停。快照按时间戳只往前走，旧的、重复的不要。
 * 重新露出来时向命令要一次整段历史（藏着那段时间页面自己没收点）。
 */
export function watchPage(
  ctx: Pick<PageContext, "call" | "onMessage" | "ui">,
  receive: (snapshot: Snapshot) => void,
  visibility: (visible: boolean) => void,
  receiveHistory?: (history: HistoryPoint[]) => void,
): () => void {
  let visible: boolean | undefined;
  let generation = 0;
  let stopped = false;
  let lastTs = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const live = (gen: number) => !stopped && visible === true && gen === generation;
  const schedule = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!live(generation)) return;
    const gen = generation;
    timer = setTimeout(() => poll(gen), PAGE_PERIOD_MS);
  };
  const accept = (raw: unknown, gen: number) => {
    if (!live(gen)) return;
    const snapshot = readSystemSnapshot(raw);
    if (!snapshot || snapshot.timestampMs <= lastTs) return;
    lastTs = snapshot.timestampMs;
    receive(snapshot);
    schedule();
  };
  function poll(gen: number) {
    if (!live(gen)) return;
    // 先排下一次：命令出错、慢了也接着要
    schedule();
    void ctx.call("sample").then((raw) => accept(raw, gen)).catch(() => {});
  }
  const loadHistory = (gen: number) => {
    if (!receiveHistory) return;
    void ctx.call("history").then((raw) => {
      if (!live(gen)) return;
      const history = readHistory(raw);
      if (history) receiveHistory(history);
    }).catch(() => {});
  };

  const offSnapshot = ctx.onMessage("system.snapshot", (raw) => accept(raw, generation));
  const setVisible = (next: boolean) => {
    if (stopped || visible === next) return;
    visible = next;
    const gen = ++generation;
    clearTimeout(timer);
    timer = undefined;
    visibility(next);
    if (!next) return;
    loadHistory(gen);
    poll(gen);
  };
  const offVisibility = ctx.ui.onVisibility(setVisible);
  setVisible(ctx.ui.visible());

  return () => {
    stopped = true;
    ++generation;
    clearTimeout(timer);
    offSnapshot();
    offVisibility();
  };
}
