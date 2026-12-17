const FIELDS = [
    "t",
    "cpuUser",
    "cpuSys",
    "memPress",
    "memUsed",
    "gpu",
    "diskR",
    "diskW",
    "netRx",
    "netTx"
];
export const PAGE_HISTORY_CAP = 400;
export function readHistory(raw) {
    if (!Array.isArray(raw) || raw.length > PAGE_HISTORY_CAP) return undefined;
    const ok = raw.every((point)=>typeof point === "object" && point !== null && FIELDS.every((key)=>typeof point[key] === "number" && Number.isFinite(point[key]) && point[key] >= 0));
    if (!ok) return undefined;
    const list = raw;
    return list.every((p, i)=>i === 0 || p.t >= list[i - 1].t) ? list : undefined;
}
export function mergeHistory(base, local, cap = PAGE_HISTORY_CAP) {
    const last = base.at(-1)?.t ?? -Infinity;
    return [
        ...base,
        ...local.filter((p)=>p.t > last)
    ].slice(-cap);
}
