import { MacSystemCollector } from "./collector.js";
const FAST_MS = 1_500;
const SLOW_MS = 5_000;
export class SystemSampler {
    listeners = new Set();
    latest;
    fastTimer;
    slowTimer;
    scope = new AbortController();
    fastPending;
    slowPending;
    collector;
    constructor(collector = new MacSystemCollector()){
        this.collector = collector;
    }
    async snapshot(maxAgeMs = Infinity) {
        if (this.latest && Date.now() - this.latest.timestampMs < maxAgeMs) {
            return this.latest;
        }
        const { signal } = this.scope;
        if (!this.latest) await this.collectSlow(signal);
        signal.throwIfAborted();
        return this.collectFast(signal);
    }
    subscribe(fn) {
        const listener = (s)=>fn(s);
        this.listeners.add(listener);
        if (this.listeners.size === 1) this.startLoop();
        return ()=>{
            if (this.listeners.delete(listener) && this.listeners.size === 0) this.stop();
        };
    }
    stop() {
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
    startLoop() {
        const { signal } = this.scope;
        const fast = ()=>{
            if (!signal.aborted) void this.collectFast(signal).catch(()=>{});
        };
        const slow = ()=>this.collectSlow(signal).catch(()=>{});
        this.collector.startMacmon();
        void slow().then(fast);
        this.fastTimer = setInterval(fast, FAST_MS);
        this.slowTimer = setInterval(()=>void slow(), SLOW_MS);
        this.fastTimer.unref();
        this.slowTimer.unref();
    }
    collectFast(signal) {
        return this.fastPending ??= this.collector.collectFast(signal).then((snap)=>{
            signal.throwIfAborted();
            this.latest = snap;
            for (const fn of this.listeners)fn(snap);
            return snap;
        }).finally(()=>{
            if (!signal.aborted) this.fastPending = undefined;
        });
    }
    collectSlow(signal) {
        return this.slowPending ??= this.collector.collectSlow(signal).finally(()=>{
            if (!signal.aborted) this.slowPending = undefined;
        });
    }
}
