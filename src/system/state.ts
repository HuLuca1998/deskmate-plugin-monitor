import type {
  MacmonInfo,
  NettopInfo,
  PowerInfo,
  Readings,
  SlowInfo,
  StaticInfo,
} from "./collector.ts";
import type { CpuTimes } from "./parsers.ts";
import { readSystemSnapshot, type SystemSnapshot } from "./snapshot.ts";

/**
 * 跨调用的采样状态（插件接口 3.0：命令随时可能在新进程里跑）。
 * 内存里是 SamplerState；存进 ctx.cache 的 "sampler" 键时，慢的几样和能耗榜不另存，
 * 放在最后一份快照里，读回来时按 slowAt / powerAt 拆出来——少存一份、校验也只走一遍 readSystemSnapshot。
 */
export interface SamplerState {
  static?: StaticInfo;
  readings?: Readings;
  slow?: SlowInfo;
  nettop?: NettopInfo;
  power?: PowerInfo;
  macmon?: MacmonInfo;
  /** 最近一份快照 */
  snapshot?: SystemSnapshot;
}

export const CACHE_KEY = "sampler";
const VERSION = 1;
/** nettop 的进程表最多留这么多（每个进程一对累计字节） */
const MAX_NETTOP = 600;

function record(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

const fin = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;

function readStatic(raw: unknown): StaticInfo | undefined {
  const r = record(raw);
  if (
    !r ||
    typeof r.chip !== "string" ||
    !r.chip ||
    !Number.isInteger(r.eCores) ||
    !Number.isInteger(r.pCores) ||
    !fin(r.memBytes) ||
    (r.eCores as number) < 0 ||
    (r.pCores as number) < 1
  )
    return undefined;
  return {
    chip: r.chip.slice(0, 80),
    eCores: r.eCores as number,
    pCores: r.pCores as number,
    memBytes: r.memBytes as number,
  };
}

function readCpus(raw: unknown): CpuTimes[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 512) return undefined;
  const out: CpuTimes[] = [];
  for (const item of raw) {
    const c = record(item);
    if (!c || ![c.user, c.nice, c.sys, c.idle, c.irq].every(fin)) return undefined;
    out.push({
      user: c.user as number,
      nice: c.nice as number,
      sys: c.sys as number,
      idle: c.idle as number,
      irq: c.irq as number,
    });
  }
  return out;
}

function readReadings(raw: unknown): Readings | undefined {
  const r = record(raw);
  const disk = record(r?.disk);
  const net = record(r?.net);
  const cpus = readCpus(r?.cpus);
  if (
    !r ||
    !fin(r.at) ||
    !cpus ||
    !disk ||
    !net ||
    !fin(disk.readBytes) ||
    !fin(disk.writeBytes) ||
    !fin(net.rxBytes) ||
    !fin(net.txBytes) ||
    typeof net.iface !== "string"
  )
    return undefined;
  return {
    at: r.at,
    cpus,
    disk: { readBytes: disk.readBytes, writeBytes: disk.writeBytes },
    net: { rxBytes: net.rxBytes, txBytes: net.txBytes, iface: net.iface.slice(0, 32) },
  };
}

function readNettop(raw: unknown): NettopInfo | undefined {
  const r = record(raw);
  const totals = record(r?.totals);
  if (!r || !fin(r.at) || !totals) return undefined;
  const out: Record<string, [number, number]> = {};
  for (const [k, v] of Object.entries(totals).slice(0, MAX_NETTOP)) {
    if (Array.isArray(v) && v.length === 2 && fin(v[0]) && fin(v[1]))
      out[k] = [v[0], v[1]];
  }
  return { at: r.at, totals: out };
}

function readMacmon(raw: unknown): MacmonInfo | undefined {
  const r = record(raw);
  const s = record(r?.sample);
  if (!r || !fin(r.at) || !s) return undefined;
  const sample: MacmonInfo["sample"] = {};
  for (const key of [
    "cpuTempC",
    "gpuTempC",
    "cpuFreqGhz",
    "gpuFreqGhz",
    "cpuPowerW",
    "gpuPowerW",
    "totalPowerW",
  ] as const) {
    const v = s[key];
    if (fin(v)) sample[key] = v;
  }
  return { at: r.at, sample };
}

/** 从 ctx.cache 读回来的东西当 unknown，逐项检查；坏的那一项丢掉，其余照用 */
export function readSamplerState(raw: unknown): SamplerState {
  const r = record(raw);
  if (!r || r.v !== VERSION) return {};
  const out: SamplerState = {};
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
    if (fin(r.slowAt))
      out.slow = {
        at: r.slowAt,
        volumes: snap.disk.volumes,
        battery: snap.battery,
        cpu: snap.top.cpu,
        memory: snap.top.memory,
        network: snap.top.network,
      };
    if (fin(r.powerAt))
      out.power = { at: r.powerAt, disk: snap.top.disk, power: snap.top.power };
  }
  return out;
}

/** 写进 ctx.cache 的样子：快照里的慢数据、能耗榜换成最新的，再记下它们是什么时候采的 */
export function samplerForCache(s: SamplerState): Record<string, unknown> {
  const snap = s.snapshot && {
    ...s.snapshot,
    disk: { ...s.snapshot.disk, volumes: s.slow?.volumes ?? s.snapshot.disk.volumes },
    battery: s.slow?.battery ?? s.snapshot.battery,
    top: {
      cpu: s.slow?.cpu ?? s.snapshot.top.cpu,
      memory: s.slow?.memory ?? s.snapshot.top.memory,
      network: s.slow?.network ?? s.snapshot.top.network,
      disk: s.power?.disk ?? s.snapshot.top.disk,
      power: s.power?.power ?? s.snapshot.top.power,
    },
  };
  const nettop = s.nettop && {
    at: s.nettop.at,
    totals: Object.fromEntries(Object.entries(s.nettop.totals).slice(0, MAX_NETTOP)),
  };
  return {
    v: VERSION,
    ...(s.static ? { static: s.static } : {}),
    ...(s.readings ? { readings: s.readings } : {}),
    ...(nettop ? { nettop } : {}),
    ...(s.macmon ? { macmon: s.macmon } : {}),
    ...(snap ? { snapshot: snap } : {}),
    ...(s.slow && snap ? { slowAt: s.slow.at } : {}),
    ...(s.power && snap ? { powerAt: s.power.at } : {}),
  };
}
