import os from "node:os";
import { readMonitorSettings } from "./format.ts";
import {
  appendHistory,
  buildWidgetViews,
  restoreHistory,
  toHistoryPoint,
} from "./history.ts";
import {
  composeSnapshot,
  type Exec,
  execWith,
  findMacmon,
  measureFast,
  measureMacmon,
  measurePower,
  measureSlow,
  readStatic,
} from "./system/collector.ts";
import type { CpuTimes } from "./system/parsers.ts";
import {
  CACHE_KEY,
  readSamplerState,
  type SamplerState,
  samplerForCache,
} from "./system/state.ts";
import { recentTrend } from "./tools.ts";
import type { HistoryPoint, MonitorSettings, SystemSnapshot } from "./types.ts";

/**
 * 采样的调度（插件接口 3.0，Deskmate adr-034）：没有常驻循环，谁调一次就采一次。
 * - 组件露着：宿主每秒跑一次 sample 触发器，这里按设置的刷新间隔跳过没到点的；
 * - 页面看得见：页面自己定时调 sample；和组件同一时刻的请求复用 REUSE_MS 内的那一份；
 * - 没人看：宿主每分钟跑一次 record，只采快的一轮、追加历史，给 recent_trend 留走势；
 * - 工具：有足够新的就用，没有就当场采（上一次读数太旧就隔 1 秒采两次，速率才准）。
 * 上一次读数和历史放 ctx.cache；模块里的这份只是保温进程里的快路，新进程从 cache 读回来照样算得对。
 */

export interface CommandContext {
  kind?: string;
  signal?: AbortSignal;
  settings: { get(): Record<string, unknown> };
  cache: {
    read(key: string): Promise<unknown>;
    write(key: string, value: unknown): Promise<void>;
  };
  widgets: {
    update(widget: string, view: Record<string, unknown> | null): Promise<void>;
  };
  emit(topic: string, data?: unknown): Promise<void>;
}

export interface MonitorDeps {
  now(): number;
  exec(signal?: AbortSignal): Exec;
  macmon(): string | undefined;
  /** 测试里喂假的 os.cpus() 读数 */
  cpus?(): CpuTimes[];
  sleep(ms: number): Promise<void>;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export const HISTORY_KEY = "history";
/** 页面和组件同一时刻各要一份时，这么新的直接复用 */
export const REUSE_MS = 750;
/** 慢的一轮（卷、电池、Top 榜）多久补一次 */
export const SLOW_MS = 5_000;
/** 能耗 / 换页榜（top -l 2，约 2 秒）多久补一次 */
export const POWER_MS = 8_000;
/** macmon 上一次结果比这旧就再采一次 */
export const MACMON_MS = 1_500;
/** macmon 结果比这旧就不拿来显示温度、功耗 */
export const MACMON_FRESH_MS = 10_000;
/** 工具：快照这么新就直接用 */
export const TOOL_FRESH_MS = 5_000;
/** 工具：上一次读数比这旧，就隔 1 秒采两次 */
export const FINE_GAP_MS = 10_000;
/** 每分钟那次：这么近采过（组件、页面开着）就不再采 */
export const RECORD_SKIP_MS = 45_000;
/** 触发器每秒一次，到点前这么点儿也算到了（定时器抖动） */
export const DUE_SLACK_MS = 300;
/** 写回 ctx.cache：连续采样时最多每 15 秒一次，停下 6 秒后补最后一次（保温 30 秒内） */
export const FLUSH_EVERY_MS = 15_000;
export const FLUSH_TRAIL_MS = 6_000;

interface Plan {
  slow: "due" | "force" | "skip";
  /** 在后台起能耗榜、macmon（不等它们） */
  extras: boolean;
  emit: boolean;
}

const LIVE: Plan = { slow: "due", extras: true, emit: true };
const LIGHT: Plan = { slow: "skip", extras: false, emit: false };

const DEFAULTS: MonitorDeps = {
  now: () => Date.now(),
  exec: execWith,
  macmon: () => findMacmon(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class Monitor {
  private readonly d: MonitorDeps;
  private loaded = false;
  private s: SamplerState = {};
  private history: HistoryPoint[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private nextDueAt: number | undefined;
  private widgetsKey: string | undefined;
  private readonly widgetJson = new Map<string, string>();
  private powerRun: Promise<void> | undefined;
  private macmonRun: Promise<void> | undefined;
  private bin: string | null | undefined;
  private dirty = false;
  private flushedAt = 0;
  private flushTimer: unknown;
  private flushCtx: CommandContext | undefined;
  private writing: Promise<void> = Promise.resolve();

  constructor(deps: Partial<MonitorDeps> = {}) {
    this.d = { ...DEFAULTS, ...deps };
  }

  /** 触发器（组件露着，每秒一次）与页面（看得见时定时调）共用 */
  sample(ctx: CommandContext): Promise<SystemSnapshot | null> {
    return this.serial(async () => {
      await this.load(ctx);
      if (ctx.kind !== "trigger") return this.reuseOrCollect(ctx);
      const settings = readMonitorSettings(ctx.settings.get());
      const key = JSON.stringify(settings);
      if (!this.due(this.d.now(), settings.refreshIntervalMs)) {
        // 没到点，但设置变了（单位、主读数）：用手上这份按新设置重画
        if (key !== this.widgetsKey && this.s.snapshot)
          await this.render(ctx, this.s.snapshot, settings, key);
        return null;
      }
      await this.render(ctx, await this.reuseOrCollect(ctx), settings, key);
      return null;
    });
  }

  /** 没人看时每分钟一次：只采快的一轮、追加历史，跑完就写回 */
  record(ctx: CommandContext): Promise<null> {
    return this.serial(async () => {
      await this.load(ctx);
      const at = this.s.readings?.at;
      const now = this.d.now();
      if (at !== undefined && at <= now && now - at < RECORD_SKIP_MS) return null;
      await this.collect(ctx, LIGHT);
      await this.flush();
      return null;
    });
  }

  /** 页面打开、重新露出来时要的整段历史 */
  getHistory(ctx: CommandContext): Promise<HistoryPoint[]> {
    return this.serial(async () => {
      await this.load(ctx);
      return this.history;
    });
  }

  /** recent_trend：攒下的历史，加上系统自己记的 1 / 5 / 15 分钟负载 */
  trend(ctx: CommandContext, minutes: number): Promise<Record<string, unknown>> {
    return this.serial(async () => {
      await this.load(ctx);
      const load = os.loadavg().map((n) => Math.round(n * 100) / 100);
      return { ...recentTrend(this.history, minutes, this.d.now()), loadAvg: load };
    });
  }

  /** 工具要的快照：足够新就用，不然当场采；slow / power / macmon 是这次要用到的那几样 */
  async fresh(
    ctx: CommandContext,
    need: { slow?: boolean; power?: boolean; macmon?: boolean } = {},
  ): Promise<SystemSnapshot> {
    const ready = await this.serial(async () => {
      await this.load(ctx);
      return this.freshEnough(need);
    });
    if (ready) return ready;
    const plan: Plan = { slow: need.slow ? "force" : "due", extras: false, emit: false };
    const now = this.d.now();
    const s = this.s;
    const stale =
      !s.readings ||
      now - s.readings.at > FINE_GAP_MS ||
      (need.slow === true && (!s.nettop || now - s.nettop.at > FINE_GAP_MS));
    const waits: Promise<unknown>[] = [];
    if (need.power && (!s.power || now - s.power.at > POWER_MS))
      waits.push(this.startPower(ctx, true));
    if (need.macmon && (!s.macmon || now - s.macmon.at > MACMON_FRESH_MS))
      waits.push(this.startMacmon(ctx, true));
    if (stale) {
      await this.serial(() => this.collect(ctx, plan));
      waits.push(this.d.sleep(1000));
    }
    await Promise.all(waits);
    const snap = await this.serial(() => this.collect(ctx, plan));
    await this.flush();
    return snap;
  }

  private freshEnough(need: {
    slow?: boolean;
    power?: boolean;
    macmon?: boolean;
  }): SystemSnapshot | undefined {
    const s = this.s;
    const now = this.d.now();
    const young = (at: number | undefined, ms: number) =>
      at !== undefined && at <= now && now - at <= ms;
    if (!s.snapshot || !young(s.snapshot.timestampMs, TOOL_FRESH_MS)) return undefined;
    if (need.slow && !young(s.slow?.at, SLOW_MS * 2)) return undefined;
    if (need.power && !young(s.power?.at, POWER_MS * 2)) return undefined;
    if (need.macmon && this.macmonBin() && !young(s.macmon?.at, MACMON_FRESH_MS))
      return undefined;
    return s.snapshot;
  }

  /** 同一个进程里的调用一条接一条改状态（采样本身几十毫秒） */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  /** 新进程第一次用：从 ctx.cache 读回上一次读数和历史 */
  private async load(ctx: CommandContext): Promise<void> {
    if (this.loaded) return;
    const [raw, hist] = await Promise.all([
      ctx.cache.read(CACHE_KEY).catch(() => null),
      ctx.cache.read(HISTORY_KEY).catch(() => null),
    ]);
    this.s = readSamplerState(raw);
    this.history = restoreHistory(hist, this.d.now());
    this.loaded = true;
  }

  /** 按设置的刷新间隔该不该采；到点了顺带排下一次（1.5 秒档按 1 秒、2 秒交替，平均 1.5 秒） */
  private due(now: number, interval: number): boolean {
    const base =
      this.nextDueAt ?? (this.s.readings ? this.s.readings.at + interval : now);
    if (now < base - DUE_SLACK_MS) return false;
    this.nextDueAt = now - base >= interval ? now + interval : base + interval;
    return true;
  }

  private async reuseOrCollect(ctx: CommandContext): Promise<SystemSnapshot> {
    const last = this.s.snapshot;
    const now = this.d.now();
    if (last && last.timestampMs <= now && now - last.timestampMs < REUSE_MS)
      return last;
    return this.collect(ctx, LIVE);
  }

  /** 采一轮（在 serial 里调）：和上一次读数相减算速率、追加历史、标记要写回 */
  private async collect(ctx: CommandContext, plan: Plan): Promise<SystemSnapshot> {
    const exec = this.d.exec(ctx.signal);
    const s = this.s;
    s.static ??= await readStatic(exec);
    const info = s.static;
    const now = this.d.now();
    const slowDue =
      plan.slow === "force" ||
      (plan.slow === "due" && (!s.slow || now - s.slow.at >= SLOW_MS));
    const [fast, slow] = await Promise.all([
      measureFast(exec, info, s.readings, now, this.d.cpus?.()),
      slowDue ? measureSlow(exec, info, s.nettop, now) : undefined,
    ]);
    ctx.signal?.throwIfAborted();
    s.readings = fast.readings;
    if (slow) {
      s.slow = slow.slow;
      s.nettop = slow.nettop;
    }
    const mm =
      s.macmon && now - s.macmon.at <= MACMON_FRESH_MS ? s.macmon : undefined;
    const snap = composeSnapshot(info, fast.fast, s.slow, s.power, mm);
    s.snapshot = snap;
    this.history = appendHistory(this.history, toHistoryPoint(snap));
    if (plan.extras) {
      void this.startPower(ctx, false);
      void this.startMacmon(ctx, false);
    }
    if (plan.emit) void ctx.emit("system.snapshot", snap).catch(() => {});
    this.markDirty(ctx);
    return snap;
  }

  /** 能耗 / 换页榜：top 要 2 秒，组件露着时在后台跑，结果下一轮拼进快照 */
  private startPower(ctx: CommandContext, force: boolean): Promise<void> {
    if (this.powerRun) return this.powerRun;
    const s = this.s;
    if (!force && s.power && this.d.now() - s.power.at < POWER_MS)
      return Promise.resolve();
    this.powerRun = measurePower(this.d.exec(), this.d.now)
      .then((power) => {
        s.power = power;
        this.markDirty(ctx);
      })
      .finally(() => {
        this.powerRun = undefined;
      });
    return this.powerRun;
  }

  /** macmon 采一次就退（约 1 秒），也在后台跑；没装就跳过 */
  private startMacmon(ctx: CommandContext, force: boolean): Promise<void> {
    const bin = this.macmonBin();
    if (!bin) return Promise.resolve();
    if (this.macmonRun) return this.macmonRun;
    const s = this.s;
    if (!force && s.macmon && this.d.now() - s.macmon.at < MACMON_MS)
      return Promise.resolve();
    this.macmonRun = measureMacmon(this.d.exec(), bin, this.d.now)
      .then((m) => {
        if (!m) return;
        s.macmon = m;
        this.markDirty(ctx);
      })
      .finally(() => {
        this.macmonRun = undefined;
      });
    return this.macmonRun;
  }

  private macmonBin(): string | undefined {
    if (this.bin === undefined) this.bin = this.d.macmon() ?? null;
    return this.bin ?? undefined;
  }

  private async render(
    ctx: CommandContext,
    snap: SystemSnapshot,
    settings: MonitorSettings,
    key: string,
  ): Promise<void> {
    this.widgetsKey = key;
    const views = buildWidgetViews(snap, this.history, settings);
    await Promise.all(
      Object.entries(views).map(async ([id, view]) => {
        const json = JSON.stringify(view);
        if (this.widgetJson.get(id) === json) return;
        this.widgetJson.set(id, json);
        await ctx.widgets
          .update(id, view as unknown as Record<string, unknown>)
          .catch(() => this.widgetJson.delete(id));
      }),
    );
  }

  private markDirty(ctx: CommandContext): void {
    this.dirty = true;
    this.flushCtx = ctx;
    if (this.flushTimer !== undefined) this.d.clearTimer(this.flushTimer);
    this.flushTimer = undefined;
    if (this.d.now() - this.flushedAt >= FLUSH_EVERY_MS) {
      void this.flush();
      return;
    }
    this.flushTimer = this.d.setTimer(() => {
      this.flushTimer = undefined;
      void this.flush();
    }, FLUSH_TRAIL_MS);
  }

  /** 上一次读数和历史写回 ctx.cache（换了进程也接得上）；正在写的先等它写完 */
  async flush(): Promise<void> {
    if (this.flushTimer !== undefined) this.d.clearTimer(this.flushTimer);
    this.flushTimer = undefined;
    await this.writing;
    const ctx = this.flushCtx;
    if (!this.dirty || !ctx) return;
    this.dirty = false;
    this.flushedAt = this.d.now();
    this.writing = Promise.all([
      ctx.cache.write(CACHE_KEY, samplerForCache(this.s)),
      ctx.cache.write(HISTORY_KEY, this.history),
    ]).then(
      () => undefined,
      () => {
        this.dirty = true;
      },
    );
    await this.writing;
  }
}
