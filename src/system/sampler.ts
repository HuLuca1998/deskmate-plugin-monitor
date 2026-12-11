import { MacSystemCollector } from "./collector.ts";
import type { SystemSnapshot } from "./snapshot.ts";

export interface SystemCollectorLike {
  startMacmon(): void;
  stopMacmon(): void;
  collectFast(signal: AbortSignal): Promise<SystemSnapshot>;
  collectSlow(signal: AbortSignal): Promise<void>;
}

const FAST_MS = 1_500;
const SLOW_MS = 5_000;

export class SystemSampler {
  private readonly listeners = new Set<(s: SystemSnapshot) => void>();
  private latest: SystemSnapshot | undefined;
  private fastTimer: ReturnType<typeof setInterval> | undefined;
  private slowTimer: ReturnType<typeof setInterval> | undefined;
  private scope = new AbortController();
  private fastPending: Promise<SystemSnapshot> | undefined;
  private slowPending: Promise<void> | undefined;

  private readonly collector: SystemCollectorLike;

  constructor(collector: SystemCollectorLike = new MacSystemCollector()) {
    this.collector = collector;
  }

  /** 默认回最新一份。工具可以指定最大缓存年龄。 */
  async snapshot(maxAgeMs = Infinity): Promise<SystemSnapshot> {
    if (this.latest && Date.now() - this.latest.timestampMs < maxAgeMs) {
      return this.latest;
    }
    const { signal } = this.scope;
    if (!this.latest) await this.collectSlow(signal);
    signal.throwIfAborted();
    return this.collectFast(signal);
  }

  subscribe(fn: (s: SystemSnapshot) => void): () => void {
    const listener = (s: SystemSnapshot) => fn(s);
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.startLoop();
    return () => {
      if (this.listeners.delete(listener) && this.listeners.size === 0) this.stop();
    };
  }

  stop(): void {
    this.listeners.clear();
    clearInterval(this.fastTimer);
    clearInterval(this.slowTimer);
    this.fastTimer = undefined;
    this.slowTimer = undefined;
    this.scope.abort();
    this.scope = new AbortController();
    this.fastPending = undefined;
    this.slowPending = undefined;
    this.collector.stopMacmon();
  }

  private startLoop(): void {
    const { signal } = this.scope;
    const fast = () => {
      if (!signal.aborted) void this.collectFast(signal).catch(() => {});
    };
    const slow = () => this.collectSlow(signal).catch(() => {});
    this.collector.startMacmon();
    void slow().then(fast);
    this.fastTimer = setInterval(fast, FAST_MS);
    this.slowTimer = setInterval(() => void slow(), SLOW_MS);
    this.fastTimer.unref();
    this.slowTimer.unref();
  }

  private collectFast(signal: AbortSignal): Promise<SystemSnapshot> {
    return this.fastPending ??= this.collector.collectFast(signal).then((snap) => {
      signal.throwIfAborted();
      this.latest = snap;
      for (const fn of this.listeners) fn(snap);
      return snap;
    }).finally(() => {
      if (!signal.aborted) this.fastPending = undefined;
    });
  }

  private collectSlow(signal: AbortSignal): Promise<void> {
    return this.slowPending ??= this.collector.collectSlow(signal).finally(() => {
      if (!signal.aborted) this.slowPending = undefined;
    });
  }
}
