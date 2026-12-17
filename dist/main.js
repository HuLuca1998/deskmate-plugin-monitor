import { Monitor } from "./monitor.js";
import { overview, readTopResource, topProcesses } from "./tools.js";
const monitor = new Monitor();
function args(params) {
    return typeof params === "object" && params !== null && !Array.isArray(params) ? params : {};
}
const int = (v, fallback)=>typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : fallback;
export function createCommands(m) {
    return {
        sample: (_p, ctx)=>m.sample(ctx),
        record: (_p, ctx)=>m.record(ctx),
        history: (_p, ctx)=>m.getHistory(ctx),
        system_overview: async (_p, ctx)=>overview(await m.fresh(ctx, {
                macmon: true
            })),
        top_processes: async (p, ctx)=>{
            const a = args(p);
            const resource = readTopResource(a.resource);
            const heavy = resource === "disk" || resource === "power";
            const snap = await m.fresh(ctx, heavy ? {
                power: true
            } : {
                slow: true
            });
            return topProcesses(snap, resource, int(a.limit, 5));
        },
        recent_trend: (p, ctx)=>m.trend(ctx, int(args(p).minutes, 3))
    };
}
export const commands = createCommands(monitor);
