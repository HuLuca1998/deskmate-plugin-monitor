import { type CommandContext, Monitor } from "./monitor.ts";
import { overview, readTopResource, topProcesses } from "./tools.ts";

/**
 * 插件接口 3.0（Deskmate adr-034）：插件是一组命令，宿主有调用时才起进程，闲 30 秒就退。
 * 清单里的触发器：组件露着时每秒跑 sample（按设置的刷新间隔跳过没到点的）、没人看时每分钟跑 record；
 * 页面看得见时自己定时 ctx.call("sample")；三个工具写在清单的 tools 里，跑同名命令。
 */

type Command = (params: unknown, ctx: CommandContext) => unknown;

/** 保温进程里共用一份（只当缓存，换了进程从 ctx.cache 读回来） */
const monitor = new Monitor();

function args(params: unknown): Record<string, unknown> {
  return typeof params === "object" && params !== null && !Array.isArray(params)
    ? (params as Record<string, unknown>)
    : {};
}

const int = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : fallback;

export function createCommands(m: Monitor): Record<string, Command> {
  return {
    sample: (_p, ctx) => m.sample(ctx),
    record: (_p, ctx) => m.record(ctx),
    history: (_p, ctx) => m.getHistory(ctx),
    system_overview: async (_p, ctx) =>
      overview(await m.fresh(ctx, { macmon: true })),
    top_processes: async (p, ctx) => {
      const a = args(p);
      const resource = readTopResource(a.resource);
      const heavy = resource === "disk" || resource === "power";
      const snap = await m.fresh(ctx, heavy ? { power: true } : { slow: true });
      return topProcesses(snap, resource, int(a.limit, 5));
    },
    recent_trend: (p, ctx) => m.trend(ctx, int(args(p).minutes, 3)),
  };
}

export const commands = createCommands(monitor);
