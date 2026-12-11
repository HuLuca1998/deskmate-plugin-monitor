/**
 * 插件后台采集系统资源，页面按此约定校验收到的快照。
 */

export interface CoreUsage {
  id: number;
  /** 能效核 (e) 或性能核 (p) */
  kind: "e" | "p";
  /** 0～100 */
  pct: number;
}

export interface CpuMetrics {
  totalPct: number;
  userPct: number;
  systemPct: number;
  idlePct: number;
  eCorePct: number;
  pCorePct: number;
  eCoreCount: number;
  pCoreCount: number;
  cores: CoreUsage[];
  freqGhz?: number;
  tempC?: number;
  powerW?: number;
}

export type PressureLevel = "normal" | "warn" | "critical";

export interface MemoryMetrics {
  totalBytes: number;
  usedBytes: number;
  appBytes: number;
  wiredBytes: number;
  compressedBytes: number;
  freeBytes: number;
  swapUsedBytes: number;
  swapTotalBytes: number;
  /** 0～100：macOS 内存压力（100 - freePercent） */
  pressurePct: number;
  pressureLevel: PressureLevel;
}

export interface GpuMetrics {
  available: boolean;
  usagePct?: number;
  rendererPct?: number;
  tilerPct?: number;
  memoryUsedBytes?: number;
  memoryAllocBytes?: number;
  memoryPct?: number;
  tempC?: number;
  freqGhz?: number;
  powerW?: number;
}

export interface VolumeUsage {
  name: string;
  mount: string;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPct: number;
}

export interface DiskMetrics {
  readBps: number;
  writeBps: number;
  volumes: VolumeUsage[];
}

export interface NetworkMetrics {
  rxBps: number;
  txBps: number;
  interfaceName: string;
  localIp?: string;
  rxTotalBytes: number;
  txTotalBytes: number;
}

export interface BatteryMetrics {
  present: boolean;
  percent: number;
  charging: boolean;
  pluggedIn: boolean;
  timeRemainingMin?: number;
  healthPct?: number;
  cycleCount?: number;
  tempC?: number;
  powerW?: number;
}

export interface TopProcessItem {
  pid: number;
  name: string;
  /** 主排序数值（CPU %、内存字节、网络 B/s 或总字节、功耗影响值、换页数） */
  value: number;
  /** 辅助数值（如网络上行/下行总字节） */
  secondary?: number;
}

export interface ResourceTopLists {
  cpu: TopProcessItem[];
  memory: TopProcessItem[];
  network: TopProcessItem[];
  disk: TopProcessItem[];
  power: TopProcessItem[];
}

export interface SystemSnapshot {
  timestampMs: number;
  uptimeSeconds: number;
  chip: string;
  loadAvg: [number, number, number];
  totalPowerW?: number;
  cpu: CpuMetrics;
  memory: MemoryMetrics;
  gpu: GpuMetrics;
  disk: DiskMetrics;
  network: NetworkMetrics;
  battery: BatteryMetrics;
  top: ResourceTopLists;
}

function record(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function num(
  v: unknown,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max
    ? v
    : undefined;
}

function optNum(
  v: unknown,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number | undefined {
  return v === undefined ? undefined : num(v, min, max);
}

function readTopList(raw: unknown): TopProcessItem[] | undefined {
  if (!Array.isArray(raw) || raw.length > 32) return undefined;
  const out: TopProcessItem[] = [];
  for (const item of raw) {
    const r = record(item);
    const pid = num(r?.pid, 0, 10_000_000);
    const value = num(r?.value, 0);
    if (
      !r ||
      pid === undefined ||
      value === undefined ||
      typeof r.name !== "string" ||
      r.name.length === 0
    ) {
      return undefined;
    }
    const secondary = optNum(r.secondary, 0);
    out.push({
      pid,
      name: r.name.slice(0, 80),
      value,
      ...(secondary !== undefined ? { secondary } : {}),
    });
  }
  return out;
}

/** 校验系统资源快照（插件页面收的一端用） */
export function readSystemSnapshot(raw: unknown): SystemSnapshot | undefined {
  const r = record(raw);
  if (!r) return undefined;
  const timestampMs = num(r.timestampMs, 0);
  const uptimeSeconds = num(r.uptimeSeconds, 0);
  if (
    timestampMs === undefined ||
    uptimeSeconds === undefined ||
    typeof r.chip !== "string" ||
    !Array.isArray(r.loadAvg) ||
    r.loadAvg.length !== 3
  ) {
    return undefined;
  }
  const l0 = num(r.loadAvg[0], 0, 10_000);
  const l1 = num(r.loadAvg[1], 0, 10_000);
  const l2 = num(r.loadAvg[2], 0, 10_000);
  if (l0 === undefined || l1 === undefined || l2 === undefined)
    return undefined;

  const cpu = record(r.cpu);
  const memory = record(r.memory);
  const gpu = record(r.gpu);
  const disk = record(r.disk);
  const network = record(r.network);
  const battery = record(r.battery);
  const top = record(r.top);
  if (!cpu || !memory || !gpu || !disk || !network || !battery || !top)
    return undefined;

  const totalPct = num(cpu.totalPct, 0, 100);
  const userPct = num(cpu.userPct, 0, 100);
  const systemPct = num(cpu.systemPct, 0, 100);
  const idlePct = num(cpu.idlePct, 0, 100);
  const eCorePct = num(cpu.eCorePct, 0, 100);
  const pCorePct = num(cpu.pCorePct, 0, 100);
  const eCoreCount = num(cpu.eCoreCount, 0, 256);
  const pCoreCount = num(cpu.pCoreCount, 0, 256);
  if (
    totalPct === undefined ||
    userPct === undefined ||
    systemPct === undefined ||
    idlePct === undefined ||
    eCorePct === undefined ||
    pCorePct === undefined ||
    eCoreCount === undefined ||
    pCoreCount === undefined ||
    !Array.isArray(cpu.cores)
  )
    return undefined;

  const cores: CoreUsage[] = [];
  for (const c of cpu.cores) {
    const cr = record(c);
    const id = num(cr?.id, 0, 256);
    const pct = num(cr?.pct, 0, 100);
    if (
      !cr ||
      id === undefined ||
      pct === undefined ||
      (cr.kind !== "e" && cr.kind !== "p")
    )
      return undefined;
    cores.push({ id, kind: cr.kind, pct });
  }

  const totalBytes = num(memory.totalBytes, 0);
  const usedBytes = num(memory.usedBytes, 0);
  const appBytes = num(memory.appBytes, 0);
  const wiredBytes = num(memory.wiredBytes, 0);
  const compressedBytes = num(memory.compressedBytes, 0);
  const freeBytes = num(memory.freeBytes, 0);
  const swapUsedBytes = num(memory.swapUsedBytes, 0);
  const swapTotalBytes = num(memory.swapTotalBytes, 0);
  const pressurePct = num(memory.pressurePct, 0, 100);
  const pLevel = memory.pressureLevel;
  if (
    totalBytes === undefined ||
    usedBytes === undefined ||
    appBytes === undefined ||
    wiredBytes === undefined ||
    compressedBytes === undefined ||
    freeBytes === undefined ||
    swapUsedBytes === undefined ||
    swapTotalBytes === undefined ||
    pressurePct === undefined ||
    (pLevel !== "normal" && pLevel !== "warn" && pLevel !== "critical")
  )
    return undefined;

  if (typeof gpu.available !== "boolean") return undefined;

  const readBps = num(disk.readBps, 0);
  const writeBps = num(disk.writeBps, 0);
  if (
    readBps === undefined ||
    writeBps === undefined ||
    !Array.isArray(disk.volumes)
  )
    return undefined;
  const volumes: VolumeUsage[] = [];
  for (const v of disk.volumes) {
    const vr = record(v);
    const vt = num(vr?.totalBytes, 0);
    const vu = num(vr?.usedBytes, 0);
    const vf = num(vr?.freeBytes, 0);
    const vp = num(vr?.usedPct, 0, 100);
    if (
      !vr ||
      typeof vr.name !== "string" ||
      typeof vr.mount !== "string" ||
      vt === undefined ||
      vu === undefined ||
      vf === undefined ||
      vp === undefined
    )
      return undefined;
    volumes.push({
      name: vr.name.slice(0, 64),
      mount: vr.mount.slice(0, 200),
      totalBytes: vt,
      usedBytes: vu,
      freeBytes: vf,
      usedPct: vp,
    });
  }

  const rxBps = num(network.rxBps, 0);
  const txBps = num(network.txBps, 0);
  const rxTotalBytes = num(network.rxTotalBytes, 0);
  const txTotalBytes = num(network.txTotalBytes, 0);
  if (
    rxBps === undefined ||
    txBps === undefined ||
    rxTotalBytes === undefined ||
    txTotalBytes === undefined ||
    typeof network.interfaceName !== "string"
  )
    return undefined;

  const battPct = num(battery.percent, 0, 100);
  if (
    typeof battery.present !== "boolean" ||
    battPct === undefined ||
    typeof battery.charging !== "boolean" ||
    typeof battery.pluggedIn !== "boolean"
  )
    return undefined;

  const topCpu = readTopList(top.cpu);
  const topMem = readTopList(top.memory);
  const topNet = readTopList(top.network);
  const topDisk = readTopList(top.disk);
  const topPower = readTopList(top.power);
  if (!topCpu || !topMem || !topNet || !topDisk || !topPower) return undefined;

  const totalPowerW = optNum(r.totalPowerW, 0, 2000);
  return {
    timestampMs,
    uptimeSeconds,
    chip: r.chip.slice(0, 100),
    loadAvg: [l0, l1, l2],
    ...(totalPowerW !== undefined ? { totalPowerW } : {}),
    cpu: {
      totalPct,
      userPct,
      systemPct,
      idlePct,
      eCorePct,
      pCorePct,
      eCoreCount,
      pCoreCount,
      cores,
      ...(optNum(cpu.freqGhz, 0, 20) !== undefined
        ? { freqGhz: optNum(cpu.freqGhz, 0, 20) }
        : {}),
      ...(optNum(cpu.tempC, -20, 160) !== undefined
        ? { tempC: optNum(cpu.tempC, -20, 160) }
        : {}),
      ...(optNum(cpu.powerW, 0, 1000) !== undefined
        ? { powerW: optNum(cpu.powerW, 0, 1000) }
        : {}),
    },
    memory: {
      totalBytes,
      usedBytes,
      appBytes,
      wiredBytes,
      compressedBytes,
      freeBytes,
      swapUsedBytes,
      swapTotalBytes,
      pressurePct,
      pressureLevel: pLevel,
    },
    gpu: {
      available: gpu.available,
      ...(optNum(gpu.usagePct, 0, 100) !== undefined
        ? { usagePct: optNum(gpu.usagePct, 0, 100) }
        : {}),
      ...(optNum(gpu.rendererPct, 0, 100) !== undefined
        ? { rendererPct: optNum(gpu.rendererPct, 0, 100) }
        : {}),
      ...(optNum(gpu.tilerPct, 0, 100) !== undefined
        ? { tilerPct: optNum(gpu.tilerPct, 0, 100) }
        : {}),
      ...(optNum(gpu.memoryUsedBytes, 0) !== undefined
        ? { memoryUsedBytes: optNum(gpu.memoryUsedBytes, 0) }
        : {}),
      ...(optNum(gpu.memoryAllocBytes, 0) !== undefined
        ? { memoryAllocBytes: optNum(gpu.memoryAllocBytes, 0) }
        : {}),
      ...(optNum(gpu.memoryPct, 0, 100) !== undefined
        ? { memoryPct: optNum(gpu.memoryPct, 0, 100) }
        : {}),
      ...(optNum(gpu.tempC, -20, 160) !== undefined
        ? { tempC: optNum(gpu.tempC, -20, 160) }
        : {}),
      ...(optNum(gpu.freqGhz, 0, 20) !== undefined
        ? { freqGhz: optNum(gpu.freqGhz, 0, 20) }
        : {}),
      ...(optNum(gpu.powerW, 0, 1000) !== undefined
        ? { powerW: optNum(gpu.powerW, 0, 1000) }
        : {}),
    },
    disk: { readBps, writeBps, volumes },
    network: {
      rxBps,
      txBps,
      interfaceName: network.interfaceName.slice(0, 32),
      ...(typeof network.localIp === "string"
        ? { localIp: network.localIp.slice(0, 64) }
        : {}),
      rxTotalBytes,
      txTotalBytes,
    },
    battery: {
      present: battery.present,
      percent: battPct,
      charging: battery.charging,
      pluggedIn: battery.pluggedIn,
      ...(optNum(battery.timeRemainingMin, 0, 100_000) !== undefined
        ? { timeRemainingMin: optNum(battery.timeRemainingMin, 0, 100_000) }
        : {}),
      ...(optNum(battery.healthPct, 0, 120) !== undefined
        ? { healthPct: optNum(battery.healthPct, 0, 120) }
        : {}),
      ...(optNum(battery.cycleCount, 0, 50_000) !== undefined
        ? { cycleCount: optNum(battery.cycleCount, 0, 50_000) }
        : {}),
      ...(optNum(battery.tempC, -20, 120) !== undefined
        ? { tempC: optNum(battery.tempC, -20, 120) }
        : {}),
      ...(optNum(battery.powerW, 0, 500) !== undefined
        ? { powerW: optNum(battery.powerW, 0, 500) }
        : {}),
    },
    top: {
      cpu: topCpu,
      memory: topMem,
      network: topNet,
      disk: topDisk,
      power: topPower,
    },
  };
}
