import os from "node:os";
import { readMonitorSettings } from "./format.js";
import { appendHistory, buildWidgetViews, restoreHistory, toHistoryPoint } from "./history.js";
import { composeSnapshot, execWith, findMacmon, measureFast, measureMacmon, measurePower, measureSlow, readStatic } from "./system/collector.js";
import { CACHE_KEY, readSamplerState, samplerForCache } from "./system/state.js";
import { recentTrend } from "./tools.js";
export const HISTORY_KEY = "history";
export const REUSE_MS = 750;
export const SLOW_MS = 5_000;
export const POWER_MS = 8_000;
export const MACMON_MS = 1_500;
export const MACMON_FRESH_MS = 10_000;
export const TOOL_FRESH_MS = 5_000;
export const FINE_GAP_MS = 10_000;
export const RECORD_SKIP_MS = 45_000;
export const DUE_SLACK_MS = 300;
export const FLUSH_EVERY_MS = 15_000;
export const FLUSH_TRAIL_MS = 6_000;
const LIVE = {
    slow: "due",
    extras: true,
    emit: true
};
const LIGHT = {
    slow: "skip",
    extras: false,
    emit: false
};
const DEFAULTS = {
    now: ()=>Date.now(),
    exec: execWith,
    macmon: ()=>findMacmon(),
    sleep: (ms)=>new Promise((resolve)=>setTimeout(resolve, ms)),
    setTimer: (fn, ms)=>setTimeout(fn, ms),
    clearTimer: (h)=>clearTimeout(h)
};
export class Monitor {
    d;
    loaded = false;
    s = {};
    history = [];
    queue = Promise.resolve();
    nextDueAt;
    widgetsKey;
    widgetJson = new Map();
    powerRun;
    macmonRun;
    bin;
    dirty = false;
    flushedAt = 0;
    flushTimer;
    flushCtx;
    writing = Promise.resolve();
    constructor(deps = {}){
        this.d = {
            ...DEFAULTS,
            ...deps
        };
    }
    sample(ctx) {
        return this.serial(async ()=>{
            await this.load(ctx);
            if (ctx.kind !== "trigger") return this.reuseOrCollect(ctx);
            const settings = readMonitorSettings(ctx.settings.get());
            const key = JSON.stringify(settings);
            if (!this.due(this.d.now(), settings.refreshIntervalMs)) {
                if (key !== this.widgetsKey && this.s.snapshot) await this.render(ctx, this.s.snapshot, settings, key);
                return null;
            }
            await this.render(ctx, await this.reuseOrCollect(ctx), settings, key);
            return null;
        });
    }
    record(ctx) {
        return this.serial(async ()=>{
            await this.load(ctx);
            const at = this.s.readings?.at;
            const now = this.d.now();
            if (at !== undefined && at <= now && now - at < RECORD_SKIP_MS) return null;
            await this.collect(ctx, LIGHT);
            await this.flush();
            return null;
        });
    }
    getHistory(ctx) {
        return this.serial(async ()=>{
            await this.load(ctx);
            return this.history;
        });
    }
    trend(ctx, minutes) {
        return this.serial(async ()=>{
            await this.load(ctx);
            const load = os.loadavg().map((n)=>Math.round(n * 100) / 100);
            return {
                ...recentTrend(this.history, minutes, this.d.now()),
                loadAvg: load
            };
        });
    }
    async fresh(ctx, need = {}) {
        const ready = await this.serial(async ()=>{
            await this.load(ctx);
            return this.freshEnough(need);
        });
        if (ready) return ready;
        const plan = {
            slow: need.slow ? "force" : "due",
            extras: false,
            emit: false
        };
        const now = this.d.now();
        const s = this.s;
        const stale = !s.readings || now - s.readings.at > FINE_GAP_MS || need.slow === true && (!s.nettop || now - s.nettop.at > FINE_GAP_MS);
        const waits = [];
        if (need.power && (!s.power || now - s.power.at > POWER_MS)) waits.push(this.startPower(ctx, true));
        if (need.macmon && (!s.macmon || now - s.macmon.at > MACMON_FRESH_MS)) waits.push(this.startMacmon(ctx, true));
        if (stale) {
            await this.serial(()=>this.collect(ctx, plan));
            waits.push(this.d.sleep(1000));
        }
        await Promise.all(waits);
        const snap = await this.serial(()=>this.collect(ctx, plan));
        await this.flush();
        return snap;
    }
    freshEnough(need) {
        const s = this.s;
        const now = this.d.now();
        const young = (at, ms)=>at !== undefined && at <= now && now - at <= ms;
        if (!s.snapshot || !young(s.snapshot.timestampMs, TOOL_FRESH_MS)) return undefined;
        if (need.slow && !young(s.slow?.at, SLOW_MS * 2)) return undefined;
        if (need.power && !young(s.power?.at, POWER_MS * 2)) return undefined;
        if (need.macmon && this.macmonBin() && !young(s.macmon?.at, MACMON_FRESH_MS)) return undefined;
        return s.snapshot;
    }
    serial(fn) {
        const run = this.queue.then(fn, fn);
        this.queue = run.catch(()=>{});
        return run;
    }
    async load(ctx) {
        if (this.loaded) return;
        const [raw, hist] = await Promise.all([
            ctx.cache.read(CACHE_KEY).catch(()=>null),
            ctx.cache.read(HISTORY_KEY).catch(()=>null)
        ]);
        this.s = readSamplerState(raw);
        this.history = restoreHistory(hist, this.d.now());
        this.loaded = true;
    }
    due(now, interval) {
        const base = this.nextDueAt ?? (this.s.readings ? this.s.readings.at + interval : now);
        if (now < base - DUE_SLACK_MS) return false;
        this.nextDueAt = now - base >= interval ? now + interval : base + interval;
        return true;
    }
    async reuseOrCollect(ctx) {
        const last = this.s.snapshot;
        const now = this.d.now();
        if (last && last.timestampMs <= now && now - last.timestampMs < REUSE_MS) return last;
        return this.collect(ctx, LIVE);
    }
    async collect(ctx, plan) {
        const exec = this.d.exec(ctx.signal);
        const s = this.s;
        s.static ??= await readStatic(exec);
        const info = s.static;
        const now = this.d.now();
        const slowDue = plan.slow === "force" || plan.slow === "due" && (!s.slow || now - s.slow.at >= SLOW_MS);
        const [fast, slow] = await Promise.all([
            measureFast(exec, info, s.readings, now, this.d.cpus?.()),
            slowDue ? measureSlow(exec, info, s.nettop, now) : undefined
        ]);
        ctx.signal?.throwIfAborted();
        s.readings = fast.readings;
        if (slow) {
            s.slow = slow.slow;
            s.nettop = slow.nettop;
        }
        const mm = s.macmon && now - s.macmon.at <= MACMON_FRESH_MS ? s.macmon : undefined;
        const snap = composeSnapshot(info, fast.fast, s.slow, s.power, mm);
        s.snapshot = snap;
        this.history = appendHistory(this.history, toHistoryPoint(snap));
        if (plan.extras) {
            void this.startPower(ctx, false);
            void this.startMacmon(ctx, false);
        }
        if (plan.emit) void ctx.emit("system.snapshot", snap).catch(()=>{});
        this.markDirty(ctx);
        return snap;
    }
    startPower(ctx, force) {
        if (this.powerRun) return this.powerRun;
        const s = this.s;
        if (!force && s.power && this.d.now() - s.power.at < POWER_MS) return Promise.resolve();
        this.powerRun = measurePower(this.d.exec(), this.d.now).then((power)=>{
            s.power = power;
            this.markDirty(ctx);
        }).finally(()=>{
            this.powerRun = undefined;
        });
        return this.powerRun;
    }
    startMacmon(ctx, force) {
        const bin = this.macmonBin();
        if (!bin) return Promise.resolve();
        if (this.macmonRun) return this.macmonRun;
        const s = this.s;
        if (!force && s.macmon && this.d.now() - s.macmon.at < MACMON_MS) return Promise.resolve();
        this.macmonRun = measureMacmon(this.d.exec(), bin, this.d.now).then((m)=>{
            if (!m) return;
            s.macmon = m;
            this.markDirty(ctx);
        }).finally(()=>{
            this.macmonRun = undefined;
        });
        return this.macmonRun;
    }
    macmonBin() {
        if (this.bin === undefined) this.bin = this.d.macmon() ?? null;
        return this.bin ?? undefined;
    }
    async render(ctx, snap, settings, key) {
        this.widgetsKey = key;
        const views = buildWidgetViews(snap, this.history, settings);
        await Promise.all(Object.entries(views).map(async ([id, view])=>{
            const json = JSON.stringify(view);
            if (this.widgetJson.get(id) === json) return;
            this.widgetJson.set(id, json);
            await ctx.widgets.update(id, view).catch(()=>this.widgetJson.delete(id));
        }));
    }
    markDirty(ctx) {
        this.dirty = true;
        this.flushCtx = ctx;
        if (this.flushTimer !== undefined) this.d.clearTimer(this.flushTimer);
        this.flushTimer = undefined;
        if (this.d.now() - this.flushedAt >= FLUSH_EVERY_MS) {
            void this.flush();
            return;
        }
        this.flushTimer = this.d.setTimer(()=>{
            this.flushTimer = undefined;
            void this.flush();
        }, FLUSH_TRAIL_MS);
    }
    async flush() {
        if (this.flushTimer !== undefined) this.d.clearTimer(this.flushTimer);
        this.flushTimer = undefined;
        await this.writing;
        const ctx = this.flushCtx;
        if (!this.dirty || !ctx) return;
        this.dirty = false;
        this.flushedAt = this.d.now();
        this.writing = Promise.all([
            ctx.cache.write(CACHE_KEY, samplerForCache(this.s)),
            ctx.cache.write(HISTORY_KEY, this.history)
        ]).then(()=>undefined, ()=>{
            this.dirty = true;
        });
        await this.writing;
    }
}
