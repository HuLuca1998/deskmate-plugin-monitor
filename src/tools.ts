import { formatBytes, formatRate, formatUptime } from "./format.ts";
import type { HistoryPoint, SystemSnapshot, TopProcessItem } from "./types.ts";

/**
 * 交给 agent 的工具（Deskmate 插件接口 3.0：写在清单 tools 里，跑同名命令，adr-016、adr-034）：都是只看，
 * 结果同时带一句人读的话和结构化的数（宿主把对象原样作为 structuredContent 交给 agent）。
 * 纯函数，单测直接喂快照。
 */

export const TOP_RESOURCES = ["cpu", "memory", "network", "disk", "power"] as const;
export type TopResource = (typeof TOP_RESOURCES)[number];

const round = (n: number, d = 1): number => Math.round(n * 10 ** d) / 10 ** d;

/** 现在这台电脑忙不忙：CPU、内存压力、GPU、磁盘与网络速率、电池 */
export function overview(s: SystemSnapshot): Record<string, unknown> {
  const mem = s.memory;
  return {
    chip: s.chip,
    uptime: formatUptime(s.uptimeSeconds),
    loadAvg: s.loadAvg.map((n) => round(n, 2)),
    cpu: {
      totalPct: round(s.cpu.totalPct),
      userPct: round(s.cpu.userPct),
      systemPct: round(s.cpu.systemPct),
      eCorePct: round(s.cpu.eCorePct),
      pCorePct: round(s.cpu.pCorePct),
      ...(s.cpu.tempC !== undefined ? { tempC: round(s.cpu.tempC) } : {}),
    },
    memory: {
      pressurePct: round(mem.pressurePct),
      pressureLevel: mem.pressureLevel,
      used: formatBytes(mem.usedBytes),
      total: formatBytes(mem.totalBytes),
      swapUsed: formatBytes(mem.swapUsedBytes),
    },
    gpu: s.gpu.available ? { usagePct: round(s.gpu.usagePct ?? 0) } : { available: false },
    disk: { read: formatRate(s.disk.readBps, "bytes"), write: formatRate(s.disk.writeBps, "bytes") },
    network: {
      download: formatRate(s.network.rxBps, "bytes"),
      upload: formatRate(s.network.txBps, "bytes"),
      interface: s.network.interfaceName,
    },
    battery: s.battery.present
      ? {
          percent: round(s.battery.percent, 0),
          charging: s.battery.charging,
          pluggedIn: s.battery.pluggedIn,
          ...(s.battery.timeRemainingMin !== undefined
            ? { minutesLeft: s.battery.timeRemainingMin }
            : {}),
        }
      : { present: false },
  };
}

/** 资源占用 Top 榜：哪些进程最占 CPU / 内存 / 网络 / 磁盘 / 能耗 */
export function topProcesses(
  s: SystemSnapshot,
  resource: TopResource,
  limit: number,
): Record<string, unknown> {
  const n = Math.max(1, Math.min(20, Math.floor(limit)));
  const unit = (p: TopProcessItem): string => {
    switch (resource) {
      case "cpu":
        return `${round(p.value)}%`;
      case "memory":
        return formatBytes(p.value);
      case "network":
      case "disk":
        return formatRate(p.value, "bytes");
      case "power":
        return `${round(p.value)}`;
    }
  };
  return {
    resource,
    processes: s.top[resource].slice(0, n).map((p) => ({
      pid: p.pid,
      name: p.name,
      value: unit(p),
    })),
  };
}

/** 最近一段时间的走势：平均与峰值。history 是插件自己攒的滚动历史 */
export function recentTrend(
  history: readonly HistoryPoint[],
  minutes: number,
  now = Date.now(),
): Record<string, unknown> {
  const span = Math.max(1, Math.min(10, minutes)) * 60_000;
  const pts = history.filter((p) => now - p.t <= span);
  if (pts.length === 0) return { minutes, samples: 0 };
  const stat = (pick: (p: HistoryPoint) => number) => {
    const v = pts.map(pick);
    return { avg: round(v.reduce((a, b) => a + b, 0) / v.length), max: round(Math.max(...v)) };
  };
  return {
    minutes,
    samples: pts.length,
    cpuPct: stat((p) => p.cpuUser + p.cpuSys),
    memoryPressurePct: stat((p) => p.memPress),
    gpuPct: stat((p) => p.gpu),
  };
}

export function readTopResource(v: unknown): TopResource {
  return TOP_RESOURCES.find((r) => r === v) ?? "cpu";
}
