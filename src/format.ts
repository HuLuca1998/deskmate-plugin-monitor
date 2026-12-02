import type { MetricTone, MonitorSettings } from "./types.ts";

export function readMonitorSettings(
  raw: Record<string, unknown> | undefined,
): MonitorSettings {
  const r = raw ?? {};
  const intervalMap: Record<string, number> = {
    fast: 1500,
    balanced: 2000,
    eco: 5000,
    "1500": 1500,
    "2000": 2000,
    "5000": 5000,
  };
  const refreshIntervalMs = intervalMap[String(r.refreshInterval)] ?? 2000;
  const tempUnit = r.tempUnit === "fahrenheit" ? "fahrenheit" : "celsius";
  const netUnit = r.netUnit === "bits" ? "bits" : "bytes";
  const memoryPrimary = r.memoryPrimary === "used" ? "used" : "pressure";
  const winMap: Record<string, number> = {
    m1: 60,
    m3: 180,
    m10: 600,
    "60": 60,
    "180": 180,
    "600": 600,
  };
  const historyWindowSec = winMap[String(r.historyWindow)] ?? 180;
  const rawTop = Number(r.topLimit);
  const topLimit =
    Number.isInteger(rawTop) && rawTop >= 3 && rawTop <= 8 ? rawTop : 6;
  return {
    refreshIntervalMs,
    tempUnit,
    netUnit,
    memoryPrimary,
    historyWindowSec,
    topLimit,
  };
}

export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u += 1;
  }
  const d = u === 0 ? 0 : val >= 100 ? 0 : decimals;
  return `${val.toFixed(d)} ${units[u]}`;
}

export function formatRate(
  bps: number,
  unit: "bytes" | "bits" = "bytes",
  compact = false,
): string {
  const safe = Number.isFinite(bps) && bps > 0 ? bps : 0;
  if (unit === "bits") {
    const bits = safe * 8;
    const units = compact ? ["b", "Kb", "Mb", "Gb"] : ["bps", "Kbps", "Mbps", "Gbps"];
    let val = bits;
    let u = 0;
    while (val >= 1000 && u < units.length - 1) {
      val /= 1000;
      u += 1;
    }
    const d = u === 0 || val >= 100 ? 0 : val >= 10 ? 0 : 1;
    return `${val.toFixed(d)}${compact ? "" : " "}${units[u]}`;
  }
  const units = compact ? ["B", "K", "M", "G"] : ["B/s", "KB/s", "MB/s", "GB/s"];
  let val = safe;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u += 1;
  }
  const d = u === 0 || val >= 100 ? 0 : val >= 10 ? 0 : 1;
  return `${val.toFixed(d)}${compact ? "" : " "}${units[u]}`;
}

export function formatTemp(
  tempC: number | undefined,
  unit: "celsius" | "fahrenheit" = "celsius",
): string {
  if (tempC === undefined || !Number.isFinite(tempC)) return "—";
  if (unit === "fahrenheit") return `${Math.round(tempC * 1.8 + 32)}°F`;
  return `${Math.round(tempC)}°`;
}

export function formatUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`;
  return `${mins} 分钟`;
}

export function toneForPct(pct: number): MetricTone {
  if (pct >= 85) return "danger";
  if (pct >= 65) return "warn";
  return "accent";
}

export function toneForPressure(
  level: "normal" | "warn" | "critical",
): MetricTone {
  if (level === "critical") return "danger";
  if (level === "warn") return "warn";
  return "ok";
}

/** 把任意数值序列归一化到 0～1，供 metrics 迷你柱图用（最多保留 20 点） */
export function normalizeSpark(
  values: readonly number[],
  fixedMax?: number,
  maxPoints = 20,
): number[] {
  const slice = values.slice(-maxPoints);
  if (slice.length === 0) return [];
  const peak = fixedMax ?? Math.max(1, ...slice);
  return slice.map((v) =>
    Math.round(Math.min(1, Math.max(0, v / peak)) * 100) / 100,
  );
}
