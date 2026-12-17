import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CpuTimes, MacmonSample } from "./parsers.ts";
import {
  computeCpuMetrics,
  parseBatteryMetrics,
  parseDfVolumes,
  parseDiskTotals,
  parseGpuMetrics,
  parseMacmonLine,
  parseMemoryMetrics,
  parseNetstatTotals,
  parseNettop,
  parsePsTop,
  parseTopPowerAndDisk,
} from "./parsers.ts";
import type {
  BatteryMetrics,
  CpuMetrics,
  GpuMetrics,
  MemoryMetrics,
  SystemSnapshot,
  TopProcessItem,
  VolumeUsage,
} from "./snapshot.ts";

/**
 * macOS 免 sudo 系统资源采集（docs/adr-015），插件接口 3.0 的写法：每个函数跑一轮命令就回，
 * 不留定时器、不留子进程；算速率要的上一次读数由调用方传进来、存到 ctx.cache（见 ../monitor.ts）。
 * - 快的一轮（~20ms）：CPU / 内存 / GPU / 磁盘速率 / 网络速率；
 * - 慢的一轮（~45ms）：磁盘卷、电池、CPU / 内存 / 网络 Top 榜；
 * - 能耗与换页 Top（top -l 2，约 2 秒）、macmon（采一次就退，约 1 秒）：调用方决定等不等。
 */

/** 跑一个系统命令，失败、超时一律回空串（缺哪样指标就空着，其余照常） */
export type Exec = (
  cmd: string,
  args: string[],
  timeoutMs?: number,
) => Promise<string>;

export function execWith(signal?: AbortSignal): Exec {
  return (cmd, args, timeoutMs = 2500) =>
    new Promise<string>((resolve) => {
      try {
        execFile(
          cmd,
          args,
          {
            ...(signal ? { signal } : {}),
            killSignal: "SIGKILL",
            timeout: timeoutMs,
            maxBuffer: 2 * 1024 * 1024,
          },
          (err, stdout) => resolve(err ? "" : (stdout ?? "")),
        );
      } catch {
        resolve("");
      }
    });
}

export function findMacmon(
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
  isExecutable = (file: string) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  },
): string | undefined {
  const candidates = [
    env.DESKMATE_MACMON,
    path.join(home, ".deskmate/bin/macmon"),
    path.join(home, ".deskmate-dev/bin/macmon"),
    "/opt/homebrew/bin/macmon",
    "/usr/local/bin/macmon",
    ...(env.PATH ?? "")
      .split(path.delimiter)
      .filter(Boolean)
      .map((dir) => path.resolve(dir, "macmon")),
  ];
  return candidates.find((file) => file && isExecutable(file));
}

export interface StaticInfo {
  chip: string;
  eCores: number;
  pCores: number;
  memBytes: number;
}

/** 算速率要的上一次读数 */
export interface Readings {
  at: number;
  cpus: CpuTimes[];
  disk: { readBytes: number; writeBytes: number };
  net: { rxBytes: number; txBytes: number; iface: string };
}

export interface SlowInfo {
  at: number;
  volumes: VolumeUsage[];
  battery: BatteryMetrics;
  cpu: TopProcessItem[];
  memory: TopProcessItem[];
  network: TopProcessItem[];
}

/** nettop 每个进程的累计字节，下一轮相减得进程网速 */
export interface NettopInfo {
  at: number;
  totals: Record<string, [number, number]>;
}

export interface PowerInfo {
  at: number;
  disk: TopProcessItem[];
  power: TopProcessItem[];
}

export interface MacmonInfo {
  at: number;
  sample: MacmonSample;
}

export interface FastParts {
  at: number;
  uptimeSeconds: number;
  loadAvg: [number, number, number];
  cpu: CpuMetrics;
  memory: MemoryMetrics;
  gpu: GpuMetrics;
  readBps: number;
  writeBps: number;
  rxBps: number;
  txBps: number;
  iface: string;
  localIp?: string;
  rxTotalBytes: number;
  txTotalBytes: number;
}

export async function readStatic(exec: Exec): Promise<StaticInfo> {
  const out = await exec("/usr/sbin/sysctl", [
    "-n",
    "machdep.cpu.brand_string",
    "hw.perflevel0.physicalcpu",
    "hw.perflevel1.physicalcpu",
    "hw.memsize",
  ]);
  const lines = out
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const info: StaticInfo = {
    chip: lines[0] || os.cpus()[0]?.model?.trim() || "Apple Silicon",
    eCores: 0,
    pCores: os.cpus().length,
    memBytes: os.totalmem(),
  };
  const p = Number(lines[1]);
  const e = Number(lines[2]);
  const mem = Number(lines[3]);
  if (Number.isInteger(p) && Number.isInteger(e) && p + e > 0) {
    info.pCores = p;
    info.eCores = e;
  }
  if (Number.isFinite(mem) && mem > 0) info.memBytes = mem;
  return info;
}

/** 上一次读数还能不能拿来相减：在这次开机之后、比现在早、核数没变 */
export function usablePrev(
  prev: Readings | undefined,
  now: number,
  cpuCount: number,
  bootAt: number,
): Readings | undefined {
  if (!prev || prev.at >= now || prev.at < bootAt) return undefined;
  return prev.cpus.length === cpuCount ? prev : undefined;
}

const perSec = (cur: number, old: number, sec: number) =>
  Math.max(0, Math.round((cur - old) / sec));

/** 快的一轮：和上一次读数相减得速率；回这一轮的数和新读数 */
export async function measureFast(
  exec: Exec,
  info: StaticInfo,
  prevRaw: Readings | undefined,
  now: number,
  cpus: CpuTimes[] = os.cpus().map((c) => ({ ...c.times })),
): Promise<{ fast: FastParts; readings: Readings }> {
  const bootAt = now - os.uptime() * 1000 - 5_000;
  const prev = usablePrev(prevRaw, now, cpus.length, bootAt);
  const cpu = computeCpuMetrics(prev?.cpus, cpus, info.eCores, info.pCores);
  const [vmOut, pressureOut, swapOut, gpuOut, diskOut, netOut, routeOut] =
    await Promise.all([
      exec("/usr/bin/vm_stat", []),
      exec("/usr/bin/memory_pressure", ["-Q"]),
      exec("/usr/sbin/sysctl", ["-n", "vm.swapusage"]),
      exec("/usr/sbin/ioreg", ["-r", "-c", "IOAccelerator", "-d", "2"]),
      exec("/usr/sbin/ioreg", ["-r", "-c", "IOBlockStorageDriver", "-d", "2"]),
      exec("/usr/sbin/netstat", ["-ibn"]),
      exec("/sbin/route", ["-n", "get", "default"]),
    ]);
  const memory = parseMemoryMetrics(vmOut, pressureOut, info.memBytes, swapOut);
  const gpu = parseGpuMetrics(gpuOut, info.memBytes);
  const disk = parseDiskTotals(diskOut);
  const iface = /interface:\s*(\S+)/.exec(routeOut)?.[1] ?? "en0";
  const net = parseNetstatTotals(netOut, iface);
  const sec = prev ? (now - prev.at) / 1000 : 0;
  const netPrev = prev && prev.net.iface === iface ? prev.net : undefined;
  const loads = os.loadavg();
  const r2 = (n: number | undefined) => Math.round((n ?? 0) * 100) / 100;
  const localIp = os
    .networkInterfaces()
    [iface]?.find((a) => a.family === "IPv4" && !a.internal)?.address;
  return {
    fast: {
      at: now,
      uptimeSeconds: Math.floor(os.uptime()),
      loadAvg: [r2(loads[0]), r2(loads[1]), r2(loads[2])],
      cpu,
      memory,
      gpu,
      readBps: prev ? perSec(disk.readBytes, prev.disk.readBytes, sec) : 0,
      writeBps: prev ? perSec(disk.writeBytes, prev.disk.writeBytes, sec) : 0,
      rxBps: netPrev ? perSec(net.rxBytes, netPrev.rxBytes, sec) : 0,
      txBps: netPrev ? perSec(net.txBytes, netPrev.txBytes, sec) : 0,
      iface,
      ...(localIp ? { localIp } : {}),
      rxTotalBytes: net.rxBytes,
      txTotalBytes: net.txBytes,
    },
    readings: { at: now, cpus, disk, net: { ...net, iface } },
  };
}

/** 慢的一轮：卷空间、电池、CPU / 内存 / 网络 Top 榜；进程网速和上一次 nettop 相减 */
export async function measureSlow(
  exec: Exec,
  info: StaticInfo,
  prevNettop: NettopInfo | undefined,
  now: number,
): Promise<{ slow: SlowInfo; nettop: NettopInfo }> {
  const [dfOut, pmsetOut, battIoreg, psOut, nettopOut] = await Promise.all([
    exec("/bin/df", ["-k", "-P"]),
    exec("/usr/bin/pmset", ["-g", "batt"]),
    exec("/usr/sbin/ioreg", ["-r", "-n", "AppleSmartBattery", "-d", "1"]),
    exec("/bin/ps", ["-Ao", "pid=,pcpu=,rss=,comm="]),
    // -x -n 跳过反向 DNS 解析，实测从 3.5s 超时降到 ~28ms
    exec(
      "/usr/bin/nettop",
      ["-P", "-L", "1", "-J", "bytes_in,bytes_out", "-x", "-n"],
      2000,
    ),
  ]);
  const cores = Math.max(1, info.eCores + info.pCores || os.cpus().length);
  const ps = parsePsTop(psOut, 8, cores);
  const prev = prevNettop && prevNettop.at < now ? prevNettop : undefined;
  const prevMap = new Map(
    Object.entries(prev?.totals ?? {}).map(([k, [inB, outB]]) => [
      k,
      { inB, outB },
    ]),
  );
  const elapsed = prev ? Math.max(0.5, (now - prev.at) / 1000) : 0;
  const net = parseNettop(nettopOut, prevMap, elapsed, 8);
  return {
    slow: {
      at: now,
      volumes: parseDfVolumes(dfOut),
      battery: pmsetOut
        ? parseBatteryMetrics(pmsetOut, battIoreg)
        : EMPTY_BATTERY,
      cpu: ps.cpu,
      memory: ps.memory,
      network: net.top,
    },
    nettop: {
      at: now,
      totals: Object.fromEntries(
        [...net.totals].map(([k, v]) => [k, [v.inB, v.outB]]),
      ),
    },
  };
}

/** 能耗与换页 Top：top 要采两次才有差值，约 2 秒 */
export async function measurePower(
  exec: Exec,
  now: () => number,
): Promise<PowerInfo> {
  const out = await exec(
    "/usr/bin/top",
    ["-l", "2", "-s", "1", "-n", "12", "-o", "power", "-stats", "pid,command,power,pageins"],
    4500,
  );
  return { at: now(), ...parseTopPowerAndDisk(out, 8) };
}

/**
 * macmon 采一次就退（`pipe -s 1`，采样窗 1 秒），不再常驻。
 * 老版本 macmon 不认 -s 会直接报错退出，超时也会被杀，不会留下一直跑的进程。
 */
export async function measureMacmon(
  exec: Exec,
  bin: string,
  now: () => number,
): Promise<MacmonInfo | undefined> {
  const out = await exec(path.resolve(bin), ["pipe", "-s", "1", "-i", "1000"], 4000);
  let sample: MacmonSample | undefined;
  for (const line of out.split("\n")) sample = parseMacmonLine(line) ?? sample;
  return sample ? { at: now(), sample } : undefined;
}

const EMPTY_BATTERY: BatteryMetrics = {
  present: false,
  percent: 100,
  charging: false,
  pluggedIn: true,
};

/** 拼成一份快照：慢的几样、能耗榜、macmon 用各自最近一次的（macmon 由调用方先筛掉过时的） */
export function composeSnapshot(
  info: StaticInfo,
  f: FastParts,
  slow: SlowInfo | undefined,
  power: PowerInfo | undefined,
  macmon: MacmonInfo | undefined,
): SystemSnapshot {
  const mm = macmon?.sample;
  return {
    timestampMs: f.at,
    uptimeSeconds: f.uptimeSeconds,
    chip: info.chip,
    loadAvg: f.loadAvg,
    ...(mm?.totalPowerW !== undefined ? { totalPowerW: mm.totalPowerW } : {}),
    cpu: {
      ...f.cpu,
      ...(mm?.cpuFreqGhz !== undefined ? { freqGhz: mm.cpuFreqGhz } : {}),
      ...(mm?.cpuTempC !== undefined ? { tempC: mm.cpuTempC } : {}),
      ...(mm?.cpuPowerW !== undefined ? { powerW: mm.cpuPowerW } : {}),
    },
    memory: f.memory,
    gpu: {
      ...f.gpu,
      ...(mm?.gpuTempC !== undefined ? { tempC: mm.gpuTempC } : {}),
      ...(mm?.gpuFreqGhz !== undefined ? { freqGhz: mm.gpuFreqGhz } : {}),
      ...(mm?.gpuPowerW !== undefined ? { powerW: mm.gpuPowerW } : {}),
    },
    disk: {
      readBps: f.readBps,
      writeBps: f.writeBps,
      volumes: slow?.volumes ?? [],
    },
    network: {
      rxBps: f.rxBps,
      txBps: f.txBps,
      interfaceName: f.iface,
      ...(f.localIp ? { localIp: f.localIp } : {}),
      rxTotalBytes: f.rxTotalBytes,
      txTotalBytes: f.txTotalBytes,
    },
    battery: slow?.battery ?? EMPTY_BATTERY,
    top: {
      cpu: slow?.cpu ?? [],
      memory: slow?.memory ?? [],
      network: slow?.network ?? [],
      disk: power?.disk ?? [],
      power: power?.power ?? [],
    },
  };
}
