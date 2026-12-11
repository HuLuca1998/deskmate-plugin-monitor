import { readMonitorSettings } from "./format.js";
import { appendHistory, buildWidgetViews, restoreHistory, toHistoryPoint } from "./history.js";
import { overview, readTopResource, recentTrend, TOP_RESOURCES, topProcesses } from "./tools.js";
import { SystemSampler } from "./system/sampler.js";
const CACHE_FLUSH_MS = 15_000;
export async function activate(ctx, sampler = new SystemSampler()) {
    let settings = readMonitorSettings(ctx.settings.get());
    let history = restoreHistory(await ctx.cache.read("history").catch(()=>null));
    let historySeq = 0;
    const offHistory = ctx.onMessage("history.request", ()=>{
        const seq = ++historySeq;
        const total = Math.max(1, Math.ceil(history.length / 100));
        for(let index = 0; index < total; index++){
            const points = history.slice(index * 100, (index + 1) * 100);
            void ctx.broadcast("history", {
                seq,
                index,
                total,
                points
            }).catch(()=>{});
        }
    });
    const offSnapshot = ctx.handle("system.snapshot", ()=>sampler.snapshot());
    let visible = 0;
    const offPresence = ctx.onPresence((presence)=>{
        visible = presence.visible;
    });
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
            void ctx.widgets.update(id, view).catch(()=>{});
        }
    };
    const handleSnapshot = (snap)=>{
        lastSnapshot = snap;
        if (visible > 0) void ctx.broadcast("system.snapshot", snap).catch(()=>{});
        history = appendHistory(history, toHistoryPoint(snap));
        void pushWidgets(snap);
        const now = Date.now();
        if (now - lastCacheFlush >= CACHE_FLUSH_MS) {
            lastCacheFlush = now;
            void ctx.cache.write("history", history).catch(()=>{});
        }
    };
    const offSettings = ctx.settings.onChange((next)=>{
        settings = readMonitorSettings(next);
        if (lastSnapshot) void pushWidgets(lastSnapshot, true);
    });
    const offCache = ctx.cache.onCleared(()=>{
        history = [];
        lastCacheFlush = Date.now();
        if (lastSnapshot) void pushWidgets(lastSnapshot, true);
    });
    const fresh = ()=>sampler.snapshot(5000);
    void ctx.tools.register([
        {
            name: "system_overview",
            title: "系统总览",
            description: "Current load of this Mac: CPU (user/system, efficiency/performance cores), memory pressure, GPU, disk and network rates, battery. Use it when the user asks whether the computer is busy, slow or hot.",
            effect: "read",
            run: async ()=>overview(await fresh())
        },
        {
            name: "top_processes",
            title: "资源占用 Top 榜",
            description: "Processes using the most of one resource right now (cpu, memory, network, disk or power). Use it to find what is slowing the Mac down.",
            inputSchema: {
                type: "object",
                properties: {
                    resource: {
                        type: "string",
                        enum: [
                            ...TOP_RESOURCES
                        ],
                        description: "Which resource to rank by."
                    },
                    limit: {
                        type: "integer",
                        minimum: 1,
                        maximum: 20,
                        description: "How many processes, default 5."
                    }
                },
                required: [
                    "resource"
                ]
            },
            effect: "read",
            run: async (args)=>topProcesses(await fresh(), readTopResource(args.resource), typeof args.limit === "number" ? args.limit : 5)
        },
        {
            name: "recent_trend",
            title: "最近走势",
            description: "Average and peak CPU, memory pressure and GPU over the last few minutes (1-10). Use it to tell a spike from sustained load.",
            inputSchema: {
                type: "object",
                properties: {
                    minutes: {
                        type: "integer",
                        minimum: 1,
                        maximum: 10,
                        description: "Window length, default 3."
                    }
                }
            },
            effect: "read",
            run: (args)=>recentTrend(history, typeof args.minutes === "number" ? args.minutes : 3)
        }
    ]).catch(()=>{});
    sampler.subscribe(handleSnapshot);
    ctx.onDispose(async ()=>{
        sampler.stop();
        offPresence();
        offSnapshot();
        offHistory();
        offSettings();
        offCache();
        await ctx.cache.write("history", history);
    });
}
