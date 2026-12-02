import { formatBytes, formatRate, formatTemp, normalizeSpark, toneForPct, toneForPressure } from "./format.js";
export const MAX_HISTORY_POINTS = 400;
export const HISTORY_CACHE_TTL_MS = 30 * 60 * 1000;
export function toHistoryPoint(s) {
    const memUsed = s.memory.totalBytes > 0 ? Math.round(s.memory.usedBytes / s.memory.totalBytes * 1000) / 10 : 0;
    return {
        t: s.timestampMs,
        cpuUser: s.cpu.userPct,
        cpuSys: s.cpu.systemPct,
        memPress: s.memory.pressurePct,
        memUsed,
        gpu: s.gpu.usagePct ?? 0,
        diskR: s.disk.readBps,
        diskW: s.disk.writeBps,
        netRx: s.network.rxBps,
        netTx: s.network.txBps
    };
}
export function appendHistory(list, point, cap = MAX_HISTORY_POINTS) {
    const next = [
        ...list,
        point
    ];
    return next.length > cap ? next.slice(next.length - cap) : next;
}
export function restoreHistory(raw, nowMs = Date.now()) {
    if (!Array.isArray(raw)) return [];
    const minT = nowMs - HISTORY_CACHE_TTL_MS;
    const out = [];
    for (const item of raw){
        if (typeof item !== "object" || item === null) continue;
        const r = item;
        const fin = (v)=>typeof v === "number" && Number.isFinite(v) && v >= 0;
        if (!fin(r.t) || r.t < minT || !fin(r.cpuUser) || !fin(r.cpuSys) || !fin(r.memPress) || !fin(r.memUsed) || !fin(r.gpu) || !fin(r.diskR) || !fin(r.diskW) || !fin(r.netRx) || !fin(r.netTx)) {
            continue;
        }
        out.push({
            t: r.t,
            cpuUser: r.cpuUser,
            cpuSys: r.cpuSys,
            memPress: r.memPress,
            memUsed: r.memUsed,
            gpu: r.gpu,
            diskR: r.diskR,
            diskW: r.diskW,
            netRx: r.netRx,
            netTx: r.netTx
        });
    }
    return out.slice(-MAX_HISTORY_POINTS);
}
export function buildWidgetViews(s, history, settings) {
    const memUsedPct = s.memory.totalBytes > 0 ? Math.round(s.memory.usedBytes / s.memory.totalBytes * 100) : 0;
    const memPrimaryVal = settings.memoryPrimary === "used" ? memUsedPct : Math.round(s.memory.pressurePct);
    const memLabel = settings.memoryPrimary === "used" ? "MEM" : "压力";
    const cpuPct = Math.round(s.cpu.totalPct);
    const gpuPct = s.gpu.available ? Math.round(s.gpu.usagePct ?? 0) : undefined;
    const tempSub = s.cpu.tempC !== undefined ? formatTemp(s.cpu.tempC, settings.tempUnit) : s.cpu.eCoreCount > 0 ? `E${Math.round(s.cpu.eCorePct)} P${Math.round(s.cpu.pCorePct)}` : undefined;
    const cpuSpark = normalizeSpark(history.map((h)=>h.cpuUser + h.cpuSys), 100, 18);
    const gpuSpark = normalizeSpark(history.map((h)=>h.gpu), 100, 18);
    const memSpark = normalizeSpark(history.map((h)=>settings.memoryPrimary === "used" ? h.memUsed : h.memPress), 100, 18);
    const netSpark = normalizeSpark(history.map((h)=>h.netRx + h.netTx), undefined, 18);
    const diskSpark = normalizeSpark(history.map((h)=>h.diskR + h.diskW), undefined, 18);
    const overview = {
        shape: "metrics",
        title: "系统总览",
        subtitle: s.chip,
        items: [
            {
                label: "CPU",
                value: `${cpuPct}%`,
                ...tempSub ? {
                    sub: tempSub
                } : {},
                ratio: cpuPct / 100,
                tone: toneForPct(cpuPct),
                spark: cpuSpark
            },
            {
                label: "GPU",
                value: gpuPct !== undefined ? `${gpuPct}%` : "—",
                ...s.gpu.memoryUsedBytes !== undefined ? {
                    sub: formatBytes(s.gpu.memoryUsedBytes, 1)
                } : {},
                ratio: (gpuPct ?? 0) / 100,
                tone: gpuPct !== undefined ? toneForPct(gpuPct) : "muted",
                spark: gpuSpark
            },
            {
                label: memLabel,
                value: `${memPrimaryVal}%`,
                sub: formatBytes(s.memory.usedBytes, 1),
                ratio: memPrimaryVal / 100,
                tone: settings.memoryPrimary === "used" ? toneForPct(memUsedPct) : toneForPressure(s.memory.pressureLevel),
                spark: memSpark
            },
            {
                label: "NET",
                value: `↓${formatRate(s.network.rxBps, settings.netUnit, true)}`,
                sub: `↑${formatRate(s.network.txBps, settings.netUnit, true)}`,
                tone: "ok",
                spark: netSpark
            }
        ]
    };
    const cpu = {
        shape: "metrics",
        title: "处理器",
        subtitle: s.cpu.freqGhz !== undefined ? `${s.cpu.freqGhz.toFixed(2)} GHz` : `负载 ${s.loadAvg[0].toFixed(2)}`,
        items: [
            {
                label: "CPU",
                value: `${cpuPct}%`,
                ...tempSub ? {
                    sub: tempSub
                } : {},
                ratio: cpuPct / 100,
                tone: toneForPct(cpuPct),
                spark: cpuSpark
            },
            ...s.cpu.eCoreCount > 0 ? [
                {
                    label: "能效核",
                    value: `${Math.round(s.cpu.eCorePct)}%`,
                    sub: `${s.cpu.eCoreCount} 核`,
                    ratio: s.cpu.eCorePct / 100,
                    tone: "warn"
                },
                {
                    label: "性能核",
                    value: `${Math.round(s.cpu.pCorePct)}%`,
                    sub: `${s.cpu.pCoreCount} 核`,
                    ratio: s.cpu.pCorePct / 100,
                    tone: "accent"
                }
            ] : [
                {
                    label: "用户",
                    value: `${Math.round(s.cpu.userPct)}%`,
                    ratio: s.cpu.userPct / 100,
                    tone: "accent"
                },
                {
                    label: "系统",
                    value: `${Math.round(s.cpu.systemPct)}%`,
                    ratio: s.cpu.systemPct / 100,
                    tone: "danger"
                }
            ]
        ]
    };
    const memory = {
        shape: "metrics",
        title: "内存与压力",
        subtitle: `${formatBytes(s.memory.usedBytes)} / ${formatBytes(s.memory.totalBytes, 0)}`,
        items: [
            {
                label: "压力",
                value: `${Math.round(s.memory.pressurePct)}%`,
                sub: `可用 ${formatBytes(s.memory.freeBytes)}`,
                ratio: s.memory.pressurePct / 100,
                tone: toneForPressure(s.memory.pressureLevel),
                spark: memSpark
            },
            {
                label: "已用",
                value: `${memUsedPct}%`,
                sub: `App ${formatBytes(s.memory.appBytes)}`,
                ratio: memUsedPct / 100,
                tone: toneForPct(memUsedPct)
            }
        ]
    };
    const io = {
        shape: "metrics",
        title: "网络与磁盘",
        subtitle: s.network.interfaceName,
        items: [
            {
                label: "下载",
                value: formatRate(s.network.rxBps, settings.netUnit, true),
                sub: `↑ ${formatRate(s.network.txBps, settings.netUnit, true)}`,
                tone: "accent",
                spark: netSpark
            },
            {
                label: "磁盘",
                value: formatRate(s.disk.readBps + s.disk.writeBps, "bytes", true),
                sub: `读 ${formatRate(s.disk.readBps, "bytes", true)} · 写 ${formatRate(s.disk.writeBps, "bytes", true)}`,
                tone: "ok",
                spark: diskSpark
            }
        ]
    };
    return {
        overview,
        cpu,
        memory,
        io
    };
}
