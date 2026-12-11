import path from "node:path";
import type {
  BatteryMetrics,
  CoreUsage,
  CpuMetrics,
  GpuMetrics,
  MemoryMetrics,
  PressureLevel,
  TopProcessItem,
  VolumeUsage,
} from "./snapshot.ts";

/**
 * macOS 系统采集命令纯函数解析器（docs/adr-015）：
 * 全部无副作用，方便用真实命令样例做单元测试与变异测试。
 */

export interface CpuTimes {
  user: number;
  nice: number;
  sys: number;
  idle: number;
  irq: number;
}

const clampPct = (n: number): number =>
  Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;

/** 根据相邻两次 os.cpus() 采样算总/用户/系统/单核及 E-P 核占用 */
export function computeCpuMetrics(
  prev: readonly CpuTimes[] | undefined,
  next: readonly CpuTimes[],
  eCoreCount: number,
  pCoreCount: number,
): CpuMetrics {
  const totalCores = next.length;
  const effCount =
    eCoreCount > 0 && eCoreCount + pCoreCount === totalCores ? eCoreCount : 0;
  const perfCount = effCount > 0 ? pCoreCount : totalCores;

  let sumUser = 0;
  let sumSys = 0;
  let sumTotal = 0;
  const cores: CoreUsage[] = [];

  for (let i = 0; i < totalCores; i++) {
    const cur = next[i];
    const old = prev?.[i];
    const kind: "e" | "p" = i < effCount ? "e" : "p";
    if (!cur || !old) {
      cores.push({ id: i, kind, pct: 0 });
      continue;
    }
    const dUser = Math.max(0, cur.user - old.user + (cur.nice - old.nice));
    const dSys = Math.max(0, cur.sys - old.sys + (cur.irq - old.irq));
    const dIdle = Math.max(0, cur.idle - old.idle);
    const dAll = dUser + dSys + dIdle;
    sumUser += dUser;
    sumSys += dSys;
    sumTotal += dAll;
    const pct = dAll > 0 ? clampPct(((dUser + dSys) / dAll) * 100) : 0;
    cores.push({ id: i, kind, pct });
  }

  const userPct = sumTotal > 0 ? clampPct((sumUser / sumTotal) * 100) : 0;
  const systemPct = sumTotal > 0 ? clampPct((sumSys / sumTotal) * 100) : 0;
  const totalPct = clampPct(userPct + systemPct);
  const idlePct = clampPct(100 - totalPct);

  const avg = (list: readonly CoreUsage[]) =>
    list.length === 0
      ? 0
      : clampPct(list.reduce((s, c) => s + c.pct, 0) / list.length);
  const eCorePct = avg(cores.filter((c) => c.kind === "e"));
  const pCorePct = avg(cores.filter((c) => c.kind === "p"));

  return {
    totalPct,
    userPct,
    systemPct,
    idlePct,
    eCorePct,
    pCorePct,
    eCoreCount: effCount,
    pCoreCount: perfCount,
    cores,
  };
}

/** 解析 vm_stat + memory_pressure -Q + vm.swapusage */
export function parseMemoryMetrics(
  vmStatText: string,
  pressureText: string,
  totalBytes: number,
  swapText: string,
): MemoryMetrics {
  const pageMatch = /page size of (\d+) bytes/i.exec(vmStatText);
  const pageSize = pageMatch ? Number(pageMatch[1]) : 16384;
  const pages = (label: string): number => {
    const re = new RegExp(`${label}:\\s*(\\d+)`, "i");
    const m = re.exec(vmStatText);
    return m ? Number(m[1]) : 0;
  };
  const wiredBytes = pages("Pages wired down") * pageSize;
  const compressedBytes =
    pages("Pages occupied by compressor") * pageSize ||
    pages("Pages stored in compressor") * pageSize;
  const anonymousBytes = pages("Anonymous pages") * pageSize;
  const purgeableBytes = pages("Pages purgeable") * pageSize;
  const appBytes = Math.max(0, anonymousBytes - purgeableBytes);
  const usedBytes = Math.min(
    totalBytes,
    appBytes + wiredBytes + compressedBytes,
  );
  const freeBytes = Math.max(0, totalBytes - usedBytes);

  const freeMatch = /System-wide memory free percentage:\s*(\d+)%/i.exec(
    pressureText,
  );
  const pressurePct = freeMatch
    ? clampPct(100 - Number(freeMatch[1]))
    : totalBytes > 0
      ? clampPct((usedBytes / totalBytes) * 100)
      : 0;
  const pressureLevel: PressureLevel =
    pressurePct >= 75 ? "critical" : pressurePct >= 50 ? "warn" : "normal";

  const parseSizeMb = (raw: string | undefined): number => {
    if (!raw) return 0;
    const m = /([\d.]+)\s*([KMG]?)/i.exec(raw);
    if (!m) return 0;
    const val = Number(m[1]);
    const unit = (m[2] ?? "M").toUpperCase();
    if (unit === "G") return Math.round(val * 1024 ** 3);
    if (unit === "K") return Math.round(val * 1024);
    return Math.round(val * 1024 ** 2);
  };
  const swapTotalBytes = parseSizeMb(
    /total\s*=\s*([\d.]+\s*[KMG]?)/i.exec(swapText)?.[1],
  );
  const swapUsedBytes = parseSizeMb(
    /used\s*=\s*([\d.]+\s*[KMG]?)/i.exec(swapText)?.[1],
  );

  return {
    totalBytes,
    usedBytes,
    appBytes,
    wiredBytes,
    compressedBytes,
    freeBytes,
    swapUsedBytes,
    swapTotalBytes,
    pressurePct,
    pressureLevel,
  };
}

/** 解析 ioreg -r -c IOAccelerator -d 2 里的 PerformanceStatistics */
export function parseGpuMetrics(
  ioregText: string,
  totalMemBytes: number,
): GpuMetrics {
  const numField = (name: string): number | undefined => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`"${escaped}"\\s*=\\s*(\\d+)`).exec(ioregText);
    return m ? Number(m[1]) : undefined;
  };
  const usagePct = numField("Device Utilization %");
  const rendererPct = numField("Renderer Utilization %");
  const tilerPct = numField("Tiler Utilization %");
  const memoryUsedBytes = numField("In use system memory");
  const memoryAllocBytes = numField("Alloc system memory");
  if (usagePct === undefined && memoryUsedBytes === undefined) {
    return { available: false };
  }
  const memoryPct =
    memoryUsedBytes !== undefined
      ? memoryAllocBytes && memoryAllocBytes > 0
        ? clampPct((memoryUsedBytes / memoryAllocBytes) * 100)
        : totalMemBytes > 0
          ? clampPct((memoryUsedBytes / totalMemBytes) * 100)
          : undefined
      : undefined;
  return {
    available: true,
    ...(usagePct !== undefined ? { usagePct: clampPct(usagePct) } : {}),
    ...(rendererPct !== undefined
      ? { rendererPct: clampPct(rendererPct) }
      : {}),
    ...(tilerPct !== undefined ? { tilerPct: clampPct(tilerPct) } : {}),
    ...(memoryUsedBytes !== undefined ? { memoryUsedBytes } : {}),
    ...(memoryAllocBytes !== undefined ? { memoryAllocBytes } : {}),
    ...(memoryPct !== undefined ? { memoryPct } : {}),
  };
}

/** 解析 ioreg -r -c IOBlockStorageDriver -d 2 累加所有块设备的读写字节数 */
export function parseDiskTotals(ioregText: string): {
  readBytes: number;
  writeBytes: number;
} {
  let readBytes = 0;
  let writeBytes = 0;
  for (const m of ioregText.matchAll(/"Bytes \(Read\)"\s*=\s*(\d+)/g)) {
    readBytes += Number(m[1]);
  }
  for (const m of ioregText.matchAll(/"Bytes \(Write\)"\s*=\s*(\d+)/g)) {
    writeBytes += Number(m[1]);
  }
  return { readBytes, writeBytes };
}

/** 解析 netstat -ibn：按网卡统计链路层累计收发字节 */
export function parseNetstatTotals(
  text: string,
  iface: string,
): { rxBytes: number; txBytes: number } {
  for (const line of text.split("\n")) {
    const cols = line.trim().split(/\s+/);
    if (cols[0] !== iface || !cols[2]?.startsWith("<Link#")) continue;
    // Link 行：Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes [Coll]
    // 有时 Address 为空导致列数少 1，从后往前取更稳：倒数 4=Ibytes，倒数 2=Obytes（带 Coll 时）；
    // 检查最后一列或倒数几列，按 Link 行标准结构判断
    const hasAddress = cols.length >= 11;
    const ibytes = Number(cols[hasAddress ? 6 : 5]);
    const obytes = Number(cols[hasAddress ? 9 : 8]);
    if (Number.isFinite(ibytes) && Number.isFinite(obytes)) {
      return { rxBytes: ibytes, txBytes: obytes };
    }
  }
  return { rxBytes: 0, txBytes: 0 };
}

const SYSTEM_VOLUME_RE =
  /^\/Volumes\/(Recovery|Preboot|VM|Update|Hardware|xarts|iSCPreboot)(\/|$)/i;

/** 解析 df -k -P：提取主数据卷与外接卷，跳过内部系统快照卷与 APFS 恢复分区 */
export function parseDfVolumes(text: string): VolumeUsage[] {
  const volumes: VolumeUsage[] = [];
  const seen = new Set<string>();
  for (const line of text.split("\n").slice(1)) {
    const m = /^(\/dev\/\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+)$/.exec(
      line.trim(),
    );
    if (!m) continue;
    const mount = (m[6] ?? "").trim();
    if (
      mount !== "/System/Volumes/Data" &&
      mount !== "/" &&
      (!mount.startsWith("/Volumes/") || SYSTEM_VOLUME_RE.test(mount))
    ) {
      continue;
    }
    const totalBytes = Number(m[2]) * 1024;
    const freeBytes = Number(m[4]) * 1024;
    // APFS 容器中 Used = Total - Available（更符合访达和 iStat 口径）
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const usedPct =
      totalBytes > 0 ? clampPct((usedBytes / totalBytes) * 100) : 0;
    const name =
      mount === "/System/Volumes/Data" || mount === "/"
        ? "Macintosh HD"
        : path.basename(mount);
    if (seen.has(name)) continue;
    seen.add(name);
    volumes.push({ name, mount, totalBytes, usedBytes, freeBytes, usedPct });
  }
  return volumes;
}

/** 解析 pmset -g batt + ioreg AppleSmartBattery */
export function parseBatteryMetrics(
  pmsetText: string,
  ioregText: string,
): BatteryMetrics {
  const pluggedIn = /AC Power/i.test(pmsetText);
  const pctMatch = /(\d+)%/.exec(pmsetText);
  if (!pctMatch) {
    return { present: false, percent: 100, charging: false, pluggedIn };
  }
  const percent = Math.min(100, Math.max(0, Number(pctMatch[1])));
  const charging =
    /\bcharging\b/i.test(pmsetText) && !/discharging/i.test(pmsetText);
  const remMatch = /(\d+):(\d+)\s+remaining/i.exec(pmsetText);
  const timeRemainingMin = remMatch
    ? Number(remMatch[1]) * 60 + Number(remMatch[2])
    : undefined;

  const ioregNum = (key: string): number | undefined => {
    const m = new RegExp(`"${key}"\\s*=\\s*(-?\\d+)`).exec(ioregText);
    return m ? Number(m[1]) : undefined;
  };
  const cycleCount = ioregNum("CycleCount");
  const rawMax = ioregNum("AppleRawMaxCapacity");
  const design = ioregNum("DesignCapacity");
  const healthPct =
    rawMax && design && design > 0
      ? clampPct(Math.min(100, (rawMax / design) * 100))
      : undefined;
  const rawTemp = ioregNum("Temperature");
  const tempC =
    rawTemp !== undefined && rawTemp > 1000
      ? Math.round((rawTemp / 100 - 273.15) * 10) / 10
      : undefined;
  const voltage = ioregNum("Voltage");
  const amperage = ioregNum("InstantAmperage");
  const powerW =
    voltage !== undefined && amperage !== undefined
      ? Math.round((Math.abs(voltage * amperage) / 1_000_000) * 10) / 10
      : undefined;

  return {
    present: true,
    percent,
    charging,
    pluggedIn,
    ...(timeRemainingMin !== undefined ? { timeRemainingMin } : {}),
    ...(healthPct !== undefined ? { healthPct } : {}),
    ...(cycleCount !== undefined ? { cycleCount } : {}),
    ...(tempC !== undefined && tempC > -10 && tempC < 90 ? { tempC } : {}),
    ...(powerW !== undefined && powerW < 300 ? { powerW } : {}),
  };
}

/** 从完整可执行路径提炼友好的应用名（如 /Applications/Docker.app/... → Docker） */
export function friendlyProcessName(comm: string): string {
  const trimmed = comm.trim();
  const appMatch = /\/([^/]+)\.app\//.exec(trimmed);
  if (appMatch?.[1]) return appMatch[1];
  const base = path.basename(trimmed);
  return base || trimmed.slice(0, 40);
}

/** 解析 ps -Ao pid=,pcpu=,rss=,comm=：按核心数归一化 CPU 占用（对齐 iStat Menus），同时产出 CPU 与内存 Top 榜 */
export function parsePsTop(
  text: string,
  limit = 8,
  coreCount = 1,
): { cpu: TopProcessItem[]; memory: TopProcessItem[] } {
  const divisor = Math.max(1, coreCount);
  const items: Array<{
    pid: number;
    cpu: number;
    memBytes: number;
    name: string;
  }> = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const cpu = Number(m[2]) / divisor;
    const memBytes = Number(m[3]) * 1024;
    const name = friendlyProcessName(m[4] ?? "");
    if (!name) continue;
    items.push({ pid, cpu, memBytes, name });
  }
  const cpu = [...items]
    .filter((p) => p.cpu > 0.05)
    .sort((a, b) => b.cpu - a.cpu)
    .slice(0, limit)
    .map((p) => ({
      pid: p.pid,
      name: p.name,
      value: Math.round(p.cpu * 10) / 10,
    }));
  const memory = [...items]
    .filter((p) => p.memBytes > 0)
    .sort((a, b) => b.memBytes - a.memBytes)
    .slice(0, limit)
    .map((p) => ({ pid: p.pid, name: p.name, value: p.memBytes }));
  return { cpu, memory };
}

/** 解析 nettop -P -L 1 -J bytes_in,bytes_out：优先按相邻快照算实时速率，无差值时按累计流量排行 */
export function parseNettop(
  text: string,
  prev: ReadonlyMap<string, { inB: number; outB: number }>,
  elapsedSec: number,
  limit = 8,
): {
  totals: Map<string, { inB: number; outB: number }>;
  top: TopProcessItem[];
} {
  const totals = new Map<string, { inB: number; outB: number }>();
  const rows: Array<{ pid: number; name: string; bps: number; total: number }> =
    [];
  for (const line of text.split("\n").slice(1)) {
    const parts = line.trim().split(",");
    if (parts.length < 3 || !parts[0]) continue;
    const label = parts[0];
    const dot = label.lastIndexOf(".");
    const name = dot > 0 ? label.slice(0, dot) : label;
    const pid = dot > 0 ? Number(label.slice(dot + 1)) || 0 : 0;
    const inB = Number(parts[1]) || 0;
    const outB = Number(parts[2]) || 0;
    if (inB === 0 && outB === 0) continue;
    const key = `${name}.${pid}`;
    totals.set(key, { inB, outB });
    const old = prev.get(key);
    const delta =
      old && elapsedSec > 0
        ? Math.max(0, inB - old.inB) + Math.max(0, outB - old.outB)
        : 0;
    const bps = elapsedSec > 0 ? Math.round(delta / elapsedSec) : 0;
    rows.push({ pid, name, bps, total: inB + outB });
  }
  const hasLive = rows.some((r) => r.bps > 0);
  const top = rows
    .sort((a, b) =>
      hasLive ? b.bps - a.bps || b.total - a.total : b.total - a.total,
    )
    .slice(0, limit)
    .map((r) => ({
      pid: r.pid,
      name: r.name,
      value: r.bps,
      secondary: r.total,
    }));
  return { totals, top };
}

/** 解析 top -l 2 -s 1 -n 12 -o power -stats pid,command,power,pageins（取第二次采样区段） */
export function parseTopPowerAndDisk(
  text: string,
  limit = 8,
): { power: TopProcessItem[]; disk: TopProcessItem[] } {
  const sections = text.split(/^PID\s+COMMAND\s+POWER\s+PAGEINS/m);
  const last = sections.at(-1);
  if (!last || sections.length < 2) return { power: [], disk: [] };
  const rows: Array<{
    pid: number;
    name: string;
    power: number;
    pageins: number;
  }> = [];
  for (const line of last.split("\n")) {
    const m = /^\s*(\d+)\s+(.+?)\s+([\d.]+)\s+(\d+)\s*$/.exec(line);
    if (!m) continue;
    rows.push({
      pid: Number(m[1]),
      name: (m[2] ?? "").trim(),
      power: Number(m[3]) || 0,
      pageins: Number(m[4]) || 0,
    });
  }
  const power = [...rows]
    .filter((r) => r.power > 0)
    .sort((a, b) => b.power - a.power)
    .slice(0, limit)
    .map((r) => ({
      pid: r.pid,
      name: r.name,
      value: Math.round(r.power * 10) / 10,
    }));
  const disk = [...rows]
    .filter((r) => r.pageins > 0)
    .sort((a, b) => b.pageins - a.pageins)
    .slice(0, limit)
    .map((r) => ({ pid: r.pid, name: r.name, value: r.pageins }));
  return { power, disk };
}

export interface MacmonSample {
  cpuTempC?: number;
  gpuTempC?: number;
  cpuFreqGhz?: number;
  gpuFreqGhz?: number;
  cpuPowerW?: number;
  gpuPowerW?: number;
  totalPowerW?: number;
}

/** 解析可选工具 macmon pipe 输出的单行 JSON（缺失或格式不对时返回 undefined，不影响基础监控） */
export function parseMacmonLine(line: string): MacmonSample | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const temp = (r.temp ?? {}) as Record<string, unknown>;
  const fin = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;
  const pFreqMhz = Array.isArray(r.pcpu_usage)
    ? fin(r.pcpu_usage[0])
    : undefined;
  const gFreqMhz = Array.isArray(r.gpu_usage) ? fin(r.gpu_usage[0]) : undefined;
  const cpuTempC = fin(temp.cpu_temp_avg);
  const gpuTempC = fin(temp.gpu_temp_avg);
  const cpuPowerW = fin(r.cpu_power);
  const gpuPowerW = fin(r.gpu_power);
  const totalPowerW = fin(r.all_power);
  return {
    ...(cpuTempC !== undefined
      ? { cpuTempC: Math.round(cpuTempC * 10) / 10 }
      : {}),
    ...(gpuTempC !== undefined
      ? { gpuTempC: Math.round(gpuTempC * 10) / 10 }
      : {}),
    ...(pFreqMhz !== undefined
      ? { cpuFreqGhz: Math.round((pFreqMhz / 1000) * 100) / 100 }
      : {}),
    ...(gFreqMhz !== undefined
      ? { gpuFreqGhz: Math.round((gFreqMhz / 1000) * 100) / 100 }
      : {}),
    ...(cpuPowerW !== undefined
      ? { cpuPowerW: Math.round(cpuPowerW * 10) / 10 }
      : {}),
    ...(gpuPowerW !== undefined
      ? { gpuPowerW: Math.round(gpuPowerW * 10) / 10 }
      : {}),
    ...(totalPowerW !== undefined
      ? { totalPowerW: Math.round(totalPowerW * 10) / 10 }
      : {}),
  };
}
