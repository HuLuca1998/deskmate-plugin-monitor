import { readMonitorSettings } from "./format.ts";
import {
  appendHistory,
  buildWidgetViews,
  restoreHistory,
  toHistoryPoint,
} from "./history.ts";
import { overview, readTopResource, recentTrend, TOP_RESOURCES, topProcesses } from "./tools.ts";
import type { HistoryPoint, SystemSnapshot } from "./types.ts";

/**
 * 资源监控后台（Deskmate 沙箱宿主页面加载，调 activate）：
 * - 订阅宿主 ctx.system.onSnapshot（零宠物联动，遵守 product.md 第 83 条）；
 * - 维护滚动历史并低频落盘到隔离缓存 ctx.cache（响应 ctx.cache.onCleared 立即清空）；
 * - 按 refreshInterval 节流更新四款多尺寸 metrics 组件，减少跨进程序列化开销；
 * - 经 ctx.tools 给 agent 三个只看的工具（插件接口 1.5，Deskmate adr-016）：总览、Top 榜、最近走势。
 */

interface HostContext {
  broadcast?(topic: string, data: unknown): Promise<void>;
  onMessage?(topic: string, fn: (data: unknown) => void): () => void;
  onDispose?(fn: () => void | Promise<void>): () => void;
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
  /** 插件接口 1.5 才有；老版本 Deskmate 上没有就不登记 */
  tools?: {
    register(
      tools: Array<{
        name: string;
        title?: string;
        description: string;
        inputSchema?: Record<string, unknown>;
        effect?: "read" | "local" | "outward";
        run(args: Record<string, unknown>): unknown;
      }>,
    ): Promise<void>;
  };
}

const CACHE_FLUSH_MS = 15_000;

export async function activate(ctx: HostContext): Promise<void> {
  let settings = readMonitorSettings(ctx.settings.get());
  let history: HistoryPoint[] = restoreHistory(
    await ctx.cache.read("history").catch(() => null),
  );
  let historySeq = 0;
  if (ctx.broadcast && ctx.onMessage) {
    ctx.onMessage("history.request", () => {
      const seq = ++historySeq;
      const total = Math.max(1, Math.ceil(history.length / 100));
      for (let index = 0; index < total; index++) {
        const points = history.slice(index * 100, (index + 1) * 100);
        void ctx.broadcast!("history", { seq, index, total, points }).catch(() => {});
      }
    });
  }
  ctx.onDispose?.(async () => {
    await ctx.cache.write("history", history);
  });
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

  const fresh = async (): Promise<SystemSnapshot> =>
    lastSnapshot && Date.now() - lastSnapshot.timestampMs < 5000
      ? lastSnapshot
      : ctx.system.snapshot();

  void ctx.tools
    ?.register([
      {
        name: "system_overview",
        title: "系统总览",
        description:
          "Current load of this Mac: CPU (user/system, efficiency/performance cores), memory pressure, GPU, disk and network rates, battery. Use it when the user asks whether the computer is busy, slow or hot.",
        effect: "read",
        run: async () => overview(await fresh()),
      },
      {
        name: "top_processes",
        title: "资源占用 Top 榜",
        description:
          "Processes using the most of one resource right now (cpu, memory, network, disk or power). Use it to find what is slowing the Mac down.",
        inputSchema: {
          type: "object",
          properties: {
            resource: { type: "string", enum: [...TOP_RESOURCES], description: "Which resource to rank by." },
            limit: { type: "integer", minimum: 1, maximum: 20, description: "How many processes, default 5." },
          },
          required: ["resource"],
        },
        effect: "read",
        run: async (args) =>
          topProcesses(
            await fresh(),
            readTopResource(args.resource),
            typeof args.limit === "number" ? args.limit : 5,
          ),
      },
      {
        name: "recent_trend",
        title: "最近走势",
        description:
          "Average and peak CPU, memory pressure and GPU over the last few minutes (1-10). Use it to tell a spike from sustained load.",
        inputSchema: {
          type: "object",
          properties: {
            minutes: { type: "integer", minimum: 1, maximum: 10, description: "Window length, default 3." },
          },
        },
        effect: "read",
        run: (args) => recentTrend(history, typeof args.minutes === "number" ? args.minutes : 3),
      },
    ])
    .catch(() => {});

  ctx.system.onSnapshot(handleSnapshot);
  try {
    const initial = await ctx.system.snapshot();
    handleSnapshot(initial);
  } catch {
    // 等待下一次快照推送
  }
}
