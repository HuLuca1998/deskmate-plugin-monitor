export type { SystemSnapshot, TopProcessItem } from "./system/snapshot.ts";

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
