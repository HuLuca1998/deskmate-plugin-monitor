import { readMonitorSettings } from "./format.js";
import { appendHistory, buildWidgetViews, restoreHistory, toHistoryPoint } from "./history.js";
const CACHE_FLUSH_MS = 15_000;
export async function activate(ctx) {
    let settings = readMonitorSettings(ctx.settings.get());
    let history = restoreHistory(await ctx.cache.read("history").catch(()=>null));
    let lastWidgetPush = 0;
    let lastCacheFlush = Date.now();
    let lastSnapshot;
    const lastJson = new Map();
    const pushWidgets = async (snap, force = false)=>{
        const now = Date.now();
        if (!force && now - lastWidgetPush < settings.refreshIntervalMs - 100) {
            return;
        }
        lastWidgetPush = now;
        const views = buildWidgetViews(snap, history, settings);
        for (const [id, view] of Object.entries(views)){
            const serialized = JSON.stringify(view);
            if (lastJson.get(id) === serialized) continue;
            lastJson.set(id, serialized);
            void ctx.widgets.update(id, view);
        }
    };
    const handleSnapshot = (snap)=>{
        lastSnapshot = snap;
        history = appendHistory(history, toHistoryPoint(snap));
        void pushWidgets(snap);
        const now = Date.now();
        if (now - lastCacheFlush >= CACHE_FLUSH_MS) {
            lastCacheFlush = now;
            void ctx.cache.write("history", history).catch(()=>{});
        }
    };
    ctx.settings.onChange((next)=>{
        settings = readMonitorSettings(next);
        if (lastSnapshot) void pushWidgets(lastSnapshot, true);
    });
    ctx.cache.onCleared(()=>{
        history = [];
        lastCacheFlush = Date.now();
        if (lastSnapshot) void pushWidgets(lastSnapshot, true);
    });
    ctx.system.onSnapshot(handleSnapshot);
    try {
        const initial = await ctx.system.snapshot();
        handleSnapshot(initial);
    } catch  {}
}
