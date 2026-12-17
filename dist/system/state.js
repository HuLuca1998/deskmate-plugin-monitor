import { readSystemSnapshot } from "./snapshot.js";
export const CACHE_KEY = "sampler";
const VERSION = 1;
const MAX_NETTOP = 600;
function record(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v) ? v : undefined;
}
const fin = (v)=>typeof v === "number" && Number.isFinite(v) && v >= 0;
function readStatic(raw) {
    const r = record(raw);
    if (!r || typeof r.chip !== "string" || !r.chip || !Number.isInteger(r.eCores) || !Number.isInteger(r.pCores) || !fin(r.memBytes) || r.eCores < 0 || r.pCores < 1) return undefined;
    return {
        chip: r.chip.slice(0, 80),
        eCores: r.eCores,
        pCores: r.pCores,
        memBytes: r.memBytes
    };
}
function readCpus(raw) {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 512) return undefined;
    const out = [];
    for (const item of raw){
        const c = record(item);
        if (!c || ![
            c.user,
            c.nice,
            c.sys,
            c.idle,
            c.irq
        ].every(fin)) return undefined;
        out.push({
            user: c.user,
            nice: c.nice,
            sys: c.sys,
            idle: c.idle,
            irq: c.irq
        });
    }
    return out;
}
function readReadings(raw) {
    const r = record(raw);
    const disk = record(r?.disk);
    const net = record(r?.net);
    const cpus = readCpus(r?.cpus);
    if (!r || !fin(r.at) || !cpus || !disk || !net || !fin(disk.readBytes) || !fin(disk.writeBytes) || !fin(net.rxBytes) || !fin(net.txBytes) || typeof net.iface !== "string") return undefined;
    return {
        at: r.at,
        cpus,
        disk: {
            readBytes: disk.readBytes,
            writeBytes: disk.writeBytes
        },
        net: {
            rxBytes: net.rxBytes,
            txBytes: net.txBytes,
            iface: net.iface.slice(0, 32)
        }
    };
}
function readNettop(raw) {
    const r = record(raw);
    const totals = record(r?.totals);
    if (!r || !fin(r.at) || !totals) return undefined;
    const out = {};
    for (const [k, v] of Object.entries(totals).slice(0, MAX_NETTOP)){
        if (Array.isArray(v) && v.length === 2 && fin(v[0]) && fin(v[1])) out[k] = [
            v[0],
            v[1]
        ];
    }
    return {
        at: r.at,
        totals: out
    };
}
function readMacmon(raw) {
    const r = record(raw);
    const s = record(r?.sample);
    if (!r || !fin(r.at) || !s) return undefined;
    const sample = {};
    for (const key of [
        "cpuTempC",
        "gpuTempC",
        "cpuFreqGhz",
        "gpuFreqGhz",
        "cpuPowerW",
        "gpuPowerW",
        "totalPowerW"
    ]){
        const v = s[key];
        if (fin(v)) sample[key] = v;
    }
    return {
        at: r.at,
        sample
    };
}
export function readSamplerState(raw) {
    const r = record(raw);
    if (!r || r.v !== VERSION) return {};
    const out = {};
    const info = readStatic(r.static);
    if (info) out.static = info;
    const readings = readReadings(r.readings);
    if (readings) out.readings = readings;
    const nettop = readNettop(r.nettop);
    if (nettop) out.nettop = nettop;
    const macmon = readMacmon(r.macmon);
    if (macmon) out.macmon = macmon;
    const snap = readSystemSnapshot(r.snapshot);
    if (snap) {
        out.snapshot = snap;
        if (fin(r.slowAt)) out.slow = {
            at: r.slowAt,
            volumes: snap.disk.volumes,
            battery: snap.battery,
            cpu: snap.top.cpu,
            memory: snap.top.memory,
            network: snap.top.network
        };
        if (fin(r.powerAt)) out.power = {
            at: r.powerAt,
            disk: snap.top.disk,
            power: snap.top.power
        };
    }
    return out;
}
export function samplerForCache(s) {
    const snap = s.snapshot && {
        ...s.snapshot,
        disk: {
            ...s.snapshot.disk,
            volumes: s.slow?.volumes ?? s.snapshot.disk.volumes
        },
        battery: s.slow?.battery ?? s.snapshot.battery,
        top: {
            cpu: s.slow?.cpu ?? s.snapshot.top.cpu,
            memory: s.slow?.memory ?? s.snapshot.top.memory,
            network: s.slow?.network ?? s.snapshot.top.network,
            disk: s.power?.disk ?? s.snapshot.top.disk,
            power: s.power?.power ?? s.snapshot.top.power
        }
    };
    const nettop = s.nettop && {
        at: s.nettop.at,
        totals: Object.fromEntries(Object.entries(s.nettop.totals).slice(0, MAX_NETTOP))
    };
    return {
        v: VERSION,
        ...s.static ? {
            static: s.static
        } : {},
        ...s.readings ? {
            readings: s.readings
        } : {},
        ...nettop ? {
            nettop
        } : {},
        ...s.macmon ? {
            macmon: s.macmon
        } : {},
        ...snap ? {
            snapshot: snap
        } : {},
        ...s.slow && snap ? {
            slowAt: s.slow.at
        } : {},
        ...s.power && snap ? {
            powerAt: s.power.at
        } : {}
    };
}
