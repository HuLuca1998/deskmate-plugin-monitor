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
export function isSharedHistory(raw) {
    if (typeof raw !== "object" || raw === null) return false;
    const r = raw;
    return Number.isSafeInteger(r.seq) && r.seq > 0 && Number.isInteger(r.total) && r.total >= 1 && r.total <= 4 && Number.isInteger(r.index) && r.index >= 0 && r.index < r.total && Array.isArray(r.points) && r.points.length <= 100 && r.points.every((point)=>typeof point === "object" && point !== null && FIELDS.every((key)=>typeof point[key] === "number" && Number.isFinite(point[key]) && point[key] >= 0));
}
export function createHistoryAssembler() {
    let seq = 0;
    let total = 0;
    let complete = false;
    let chunks = new Map();
    return (raw)=>{
        if (!isSharedHistory(raw)) return undefined;
        if (raw.index === 0 && raw.seq > seq) {
            seq = raw.seq;
            total = raw.total;
            complete = false;
            chunks = new Map();
        }
        if (raw.seq !== seq || raw.total !== total || complete) return undefined;
        chunks.set(raw.index, raw.points);
        if (chunks.size !== total) return undefined;
        complete = true;
        return Array.from({
            length: total
        }, (_, index)=>chunks.get(index)).flat();
    };
}
