import { formatBytes, formatRate, formatUptime } from "./format.js";
export const TOP_RESOURCES = [
    "cpu",
    "memory",
    "network",
    "disk",
    "power"
];
const round = (n, d = 1)=>Math.round(n * 10 ** d) / 10 ** d;
export function overview(s) {
    const mem = s.memory;
    return {
        chip: s.chip,
        uptime: formatUptime(s.uptimeSeconds),
        loadAvg: s.loadAvg.map((n)=>round(n, 2)),
        cpu: {
            totalPct: round(s.cpu.totalPct),
            userPct: round(s.cpu.userPct),
            systemPct: round(s.cpu.systemPct),
            eCorePct: round(s.cpu.eCorePct),
            pCorePct: round(s.cpu.pCorePct),
            ...s.cpu.tempC !== undefined ? {
                tempC: round(s.cpu.tempC)
            } : {}
        },
        memory: {
            pressurePct: round(mem.pressurePct),
            pressureLevel: mem.pressureLevel,
            used: formatBytes(mem.usedBytes),
            total: formatBytes(mem.totalBytes),
            swapUsed: formatBytes(mem.swapUsedBytes)
        },
        gpu: s.gpu.available ? {
            usagePct: round(s.gpu.usagePct ?? 0)
        } : {
            available: false
        },
        disk: {
            read: formatRate(s.disk.readBps, "bytes"),
            write: formatRate(s.disk.writeBps, "bytes")
        },
        network: {
            download: formatRate(s.network.rxBps, "bytes"),
            upload: formatRate(s.network.txBps, "bytes"),
            interface: s.network.interfaceName
        },
        battery: s.battery.present ? {
            percent: round(s.battery.percent, 0),
            charging: s.battery.charging,
            pluggedIn: s.battery.pluggedIn,
            ...s.battery.timeRemainingMin !== undefined ? {
                minutesLeft: s.battery.timeRemainingMin
            } : {}
        } : {
            present: false
        }
    };
}
export function topProcesses(s, resource, limit) {
    const n = Math.max(1, Math.min(20, Math.floor(limit)));
    const unit = (p)=>{
        switch(resource){
            case "cpu":
                return `${round(p.value)}%`;
            case "memory":
                return formatBytes(p.value);
            case "network":
            case "disk":
                return formatRate(p.value, "bytes");
            case "power":
                return `${round(p.value)}`;
        }
    };
    return {
        resource,
        processes: s.top[resource].slice(0, n).map((p)=>({
                pid: p.pid,
                name: p.name,
                value: unit(p)
            }))
    };
}
export function recentTrend(history, minutes, now = Date.now()) {
    const span = Math.max(1, Math.min(10, minutes)) * 60_000;
    const pts = history.filter((p)=>now - p.t <= span);
    if (pts.length === 0) return {
        minutes,
        samples: 0
    };
    const stat = (pick)=>{
        const v = pts.map(pick);
        return {
            avg: round(v.reduce((a, b)=>a + b, 0) / v.length),
            max: round(Math.max(...v))
        };
    };
    return {
        minutes,
        samples: pts.length,
        cpuPct: stat((p)=>p.cpuUser + p.cpuSys),
        memoryPressurePct: stat((p)=>p.memPress),
        gpuPct: stat((p)=>p.gpu)
    };
}
export function readTopResource(v) {
    return TOP_RESOURCES.find((r)=>r === v) ?? "cpu";
}
