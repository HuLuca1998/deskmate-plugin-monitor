export interface CoreUsage {
  id: number;
  kind: "e" | "p";
  pct: number;
}

export interface TopProcessItem {
  pid: number;
  name: string;
  value: number;
  secondary?: number;
}

export interface SystemSnapshot {
  timestampMs: number;
  uptimeSeconds: number;
  chip: string;
  loadAvg: [number, number, number];
  totalPowerW?: number;
  cpu: {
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
  };
  memory: {
    totalBytes: number;
    usedBytes: number;
    appBytes: number;
    wiredBytes: number;
    compressedBytes: number;
    freeBytes: number;
    swapUsedBytes: number;
    swapTotalBytes: number;
    pressurePct: number;
    pressureLevel: "normal" | "warn" | "critical";
  };
  gpu: {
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
  };
  disk: {
    readBps: number;
    writeBps: number;
    volumes: Array<{
      name: string;
      mount: string;
      totalBytes: number;
      usedBytes: number;
      freeBytes: number;
      usedPct: number;
    }>;
  };
  network: {
    rxBps: number;
    txBps: number;
    interfaceName: string;
    localIp?: string;
    rxTotalBytes: number;
    txTotalBytes: number;
  };
  battery: {
    present: boolean;
    percent: number;
    charging: boolean;
    pluggedIn: boolean;
    timeRemainingMin?: number;
    healthPct?: number;
    cycleCount?: number;
    tempC?: number;
    powerW?: number;
  };
  top: {
    cpu: TopProcessItem[];
    memory: TopProcessItem[];
    network: TopProcessItem[];
    disk: TopProcessItem[];
    power: TopProcessItem[];
  };
}

export interface MonitorSettings {
  refreshIntervalMs: number;
  tempUnit: "celsius" | "fahrenheit";
  netUnit: "bytes" | "bits";
  memoryPrimary: "pressure" | "used";
  historyWindowSec: number;
  topLimit: number;
}

export interface HistoryPoint {
  t: number;
  cpuUser: number;
  cpuSys: number;
  memPress: number;
  memUsed: number;
  gpu: number;
  diskR: number;
  diskW: number;
  netRx: number;
  netTx: number;
}

export type MetricTone = "accent" | "ok" | "warn" | "danger" | "muted";

export interface MetricsWidgetView {
  shape: "metrics";
  title: string;
  subtitle?: string;
  items: Array<{
    label: string;
    value: string;
    sub?: string;
    ratio?: number;
    tone?: MetricTone;
    spark?: number[];
  }>;
}
