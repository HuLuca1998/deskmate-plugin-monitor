import { readMonitorSettings } from "./format.ts";
import {
  appendHistory,
  buildWidgetViews,
  restoreHistory,
  toHistoryPoint,
} from "./history.ts";
import type { HistoryPoint, SystemSnapshot } from "./types.ts";

/**
 * 资源监控后台（Deskmate 沙箱宿主页面加载，调 activate）：
 * - 订阅宿主 ctx.system.onSnapshot（零宠物联动，遵守 product.md 第 83 条）；
 * - 维护滚动历史并低频落盘到隔离缓存 ctx.cache（响应 ctx.cache.onCleared 立即清空）；
 * - 按 refreshInterval 节流更新四款多尺寸 metrics 组件，减少跨进程序列化开销。
 */

interface HostContext {
  settings: {
    get(): Record<string, unknown>;
    onChange(fn: (values: Record<string, unknown>) => void): () => void;
  };
  cache: {
    read(key: string): Promise<unknown>;
    write(key: string, value: unknown): Promise<void>;
    onCleared(fn: () => void): () => void;
  };
  widgets: {
    update(widget: string, view: Record<string, unknown> | null): Promise<void>;
  };
  system: {
    snapshot(): Promise<SystemSnapshot>;
    onSnapshot(fn: (s: SystemSnapshot) => void): () => void;
  };
}

const CACHE_FLUSH_MS = 15_000;

export async function activate(ctx: HostContext): Promise<void> {
  let settings = readMonitorSettings(ctx.settings.get());
  let history: HistoryPoint[] = restoreHistory(
    await ctx.cache.read("history").catch(() => null),
  );
  let lastWidgetPush = 0;
  let lastCacheFlush = Date.now();
  let lastSnapshot: SystemSnapshot | undefined;
  const lastJson = new Map<string, string>();

  const pushWidgets = async (snap: SystemSnapshot, force = false) => {
    const now = Date.now();
    if (!force && now - lastWidgetPush < settings.refreshIntervalMs - 100) {
      return;
    }
    lastWidgetPush = now;
    const views = buildWidgetViews(snap, history, settings);
    for (const [id, view] of Object.entries(views)) {
      const serialized = JSON.stringify(view);
      if (lastJson.get(id) === serialized) continue;
      lastJson.set(id, serialized);
      void ctx.widgets.update(id, view as unknown as Record<string, unknown>);
    }
  };

  const handleSnapshot = (snap: SystemSnapshot) => {
    lastSnapshot = snap;
    history = appendHistory(history, toHistoryPoint(snap));
    void pushWidgets(snap);
    const now = Date.now();
    if (now - lastCacheFlush >= CACHE_FLUSH_MS) {
      lastCacheFlush = now;
      void ctx.cache.write("history", history).catch(() => {});
    }
  };

  ctx.settings.onChange((next) => {
    settings = readMonitorSettings(next);
    if (lastSnapshot) void pushWidgets(lastSnapshot, true);
  });

  ctx.cache.onCleared(() => {
    history = [];
    lastCacheFlush = Date.now();
    if (lastSnapshot) void pushWidgets(lastSnapshot, true);
  });

  ctx.system.onSnapshot(handleSnapshot);
  try {
    const initial = await ctx.system.snapshot();
    handleSnapshot(initial);
  } catch {
    // 等待下一次快照推送
  }
}
