/**
 * UI 共享渲染原语与格式化工具（供 menu / card / panel 共用，零外部依赖）。
 * 全部图表柱体只用 transform: scaleY / scaleX，保证 60fps+ 零布局重排。
 */

import {
  formatBytes as fmtBytes,
  formatRate as fmtRate,
  formatTemp as fmtTemp,
  formatUptime as fmtUptime,
  readMonitorSettings as parseSettings,
} from "../src/format.ts";
import { toHistoryPoint as pointFromSnapshot } from "../src/history.ts";
import type {
  CoreUsage,
  GpuMetrics,
  MemoryMetrics,
  SystemSnapshot as Snapshot,
} from "../src/system/snapshot.ts";
import type { HistoryPoint, MonitorSettings as UiSettings } from "../src/types.ts";

export { fmtBytes, fmtRate, fmtTemp, fmtUptime, parseSettings, pointFromSnapshot };
export type { HistoryPoint, Snapshot, UiSettings };

export type TopTab = "cpu" | "memory" | "network" | "disk" | "power";

export const TOP_TABS: readonly { id: TopTab; label: string }[] = [
  { id: "cpu", label: "CPU" },
  { id: "memory", label: "内存" },
  { id: "network", label: "网络" },
  { id: "disk", label: "磁盘" },
  { id: "power", label: "能耗" },
];

export function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function pressureColor(level: "normal" | "warn" | "critical"): string {
  if (level === "critical") return "var(--m-danger)";
  if (level === "warn") return "var(--m-warn)";
  return "var(--m-ok)";
}

/** 局部更新容器内的 data-slot 节点，避免整页重绘 */
export function createSlotStore(root: HTMLElement) {
  const map = new Map<string, HTMLElement>();
  return {
    collect(): void {
      map.clear();
      for (const el of root.querySelectorAll<HTMLElement>("[data-slot]")) {
        const k = el.dataset.slot;
        if (k) map.set(k, el);
      }
    },
    setHtml(name: string, html: string): void {
      const el = map.get(name);
      if (el) el.innerHTML = html;
    },
    setText(name: string, text: string): void {
      const el = map.get(name);
      if (el && el.textContent !== text) el.textContent = text;
    },
  };
}

export function memoryBreakdown(m: MemoryMetrics) {
  const total = m.totalBytes;
  return {
    usedPct: total > 0 ? Math.round((m.usedBytes / total) * 100) : 0,
    appRatio: total > 0 ? m.appBytes / total : 0,
    wiredRatio: total > 0 ? m.wiredBytes / total : 0,
    compRatio: total > 0 ? m.compressedBytes / total : 0,
  };
}

export function gpuExtraGauges(gpu: GpuMetrics, tempUnit: UiSettings["tempUnit"]) {
  const third =
    gpu.tempC !== undefined
      ? { ratio: Math.min(1, gpu.tempC / 105), val: fmtTemp(gpu.tempC, tempUnit), lbl: "温度", color: "var(--m-warn)" }
      : { ratio: (gpu.rendererPct ?? 0) / 100, val: `${Math.round(gpu.rendererPct ?? 0)}%`, lbl: "渲染", color: "var(--m-user)" };
  const fourth =
    gpu.freqGhz !== undefined
      ? { ratio: Math.min(1, gpu.freqGhz / 1.6), val: gpu.freqGhz.toFixed(2), lbl: "GHz", color: "var(--m-ok)" }
      : { ratio: (gpu.tilerPct ?? 0) / 100, val: `${Math.round(gpu.tilerPct ?? 0)}%`, lbl: "图块", color: "var(--m-sys)" };
  return { third, fourth };
}

/** 单段 SVG 圆环 */
export function renderRing(opts: {
  ratio: number;
  size: number;
  stroke: number;
  color: string;
  valueHtml: string;
  labelHtml?: string;
  title?: string;
}): string {
  const r = (opts.size - opts.stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(1, opts.ratio));
  const offset = c * (1 - pct);
  const titleAttr = opts.title ? ` title="${esc(opts.title)}"` : "";
  return `
    <div class="ring-wrap" style="width:${opts.size}px;height:${opts.size}px"${titleAttr}>
      <svg width="${opts.size}" height="${opts.size}" viewBox="0 0 ${opts.size} ${opts.size}" aria-hidden="true">
        <circle cx="${opts.size / 2}" cy="${opts.size / 2}" r="${r}" fill="none" stroke="var(--m-track)" stroke-width="${opts.stroke}" />
        <circle cx="${opts.size / 2}" cy="${opts.size / 2}" r="${r}" fill="none" stroke="${opts.color}" stroke-width="${opts.stroke}" stroke-linecap="round" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" />
      </svg>
      <div class="ring-center">
        <span class="ring-val mono">${opts.valueHtml}</span>
        ${opts.labelHtml ? `<span class="ring-lbl">${opts.labelHtml}</span>` : ""}
      </div>
    </div>
  `;
}

export function renderCoreRings(cores: readonly CoreUsage[], size: number, stroke: number): string {
  return cores
    .map((c) =>
      renderRing({
        ratio: c.pct / 100,
        size,
        stroke,
        color: c.kind === "e" ? "var(--m-sys)" : "var(--m-user)",
        valueHtml: "",
        title: `${c.kind === "e" ? "能效核心" : "性能核心"} #${c.id + 1}: ${Math.round(c.pct)}%`,
      }),
    )
    .join("");
}

/** 多段内存细分圆环（App / 联动 Wired / 已压缩 Compressed） */
export function renderMemoryRing(opts: {
  size: number;
  stroke: number;
  appRatio: number;
  wiredRatio: number;
  compRatio: number;
  usedPct: number;
}): string {
  const r = (opts.size - opts.stroke) / 2;
  const c = 2 * Math.PI * r;
  const segs = [
    { ratio: Math.max(0, Math.min(1, opts.appRatio)), color: "var(--m-user)" },
    { ratio: Math.max(0, Math.min(1, opts.wiredRatio)), color: "var(--m-sys)" },
    { ratio: Math.max(0, Math.min(1, opts.compRatio)), color: "var(--m-warn)" },
  ];
  let acc = 0;
  const circles = segs
    .map((s) => {
      const len = s.ratio * c;
      const dashOffset = -acc * c;
      acc += s.ratio;
      if (len <= 0.4) return "";
      return `<circle cx="${opts.size / 2}" cy="${opts.size / 2}" r="${r}" fill="none" stroke="${s.color}" stroke-width="${opts.stroke}" stroke-dasharray="${len.toFixed(2)} ${c.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}" />`;
    })
    .join("");
  return `
    <div class="ring-wrap" style="width:${opts.size}px;height:${opts.size}px">
      <svg width="${opts.size}" height="${opts.size}" viewBox="0 0 ${opts.size} ${opts.size}" aria-hidden="true">
        <circle cx="${opts.size / 2}" cy="${opts.size / 2}" r="${r}" fill="none" stroke="var(--m-track)" stroke-width="${opts.stroke}" />
        ${circles}
      </svg>
      <div class="ring-center">
        <span class="ring-val mono" style="font-size:${Math.round(opts.size * 0.23)}px">${opts.usedPct}%</span>
        <span class="ring-lbl" style="font-size:${Math.max(9, Math.round(opts.size * 0.11))}px">内存</span>
      </div>
    </div>
  `;
}

/** CPU 双色堆叠柱图（用户蓝 + 系统粉红） */
export function renderCpuChart(history: readonly HistoryPoint[], slots = 48): string {
  const slice = history.slice(-slots);
  const pad = Math.max(0, slots - slice.length);
  const cols: string[] = [];
  for (let i = 0; i < pad; i++) {
    cols.push('<div class="stacked-col"></div>');
  }
  for (const h of slice) {
    const userH = Math.max(0, Math.min(100, h.cpuUser));
    const sysH = Math.max(0, Math.min(100 - userH, h.cpuSys));
    const total = Math.max(1.5, userH + sysH);
    cols.push(
      `<div class="stacked-col" title="总 ${Math.round(total)}% · 用户 ${Math.round(userH)}% · 系统 ${Math.round(sysH)}%">` +
        `<span class="stacked-seg sys" style="height:${sysH}%"></span>` +
        `<span class="stacked-seg user" style="height:${userH}%"></span>` +
        `</div>`,
    );
  }
  return `<div class="stacked-chart">${cols.join("")}</div>`;
}

/** 双向实时柱图（磁盘 读/写 或 网络 下行/上行） */
export function renderBidirChart(
  upValues: readonly number[],
  downValues: readonly number[],
  kind: "disk" | "net",
  slots = 44,
): { html: string; peakUp: number; peakDown: number } {
  const upSlice = upValues.slice(-slots);
  const downSlice = downValues.slice(-slots);
  const peakUp = Math.max(1024, ...upSlice);
  const peakDown = Math.max(1024, ...downSlice);
  const pad = Math.max(0, slots - upSlice.length);
  const upClass = kind === "disk" ? "up" : "net-rx";
  const downClass = kind === "disk" ? "down" : "net-tx";
  const cols: string[] = [];
  for (let i = 0; i < pad; i++) {
    cols.push('<div class="bidir-col"><div class="bidir-half top"></div><div class="bidir-half bot"></div></div>');
  }
  for (let i = 0; i < upSlice.length; i++) {
    const u = Math.min(1, Math.max(0.03, (upSlice[i] ?? 0) / peakUp));
    const d = Math.min(1, Math.max(0.03, (downSlice[i] ?? 0) / peakDown));
    cols.push(
      `<div class="bidir-col">` +
        `<div class="bidir-half top"><span class="bidir-bar ${upClass}" style="transform:scaleY(${u.toFixed(3)})"></span></div>` +
        `<div class="bidir-half bot"><span class="bidir-bar ${downClass}" style="transform:scaleY(${d.toFixed(3)})"></span></div>` +
        `</div>`,
    );
  }
  return {
    html: `<div class="bidir-chart">${cols.join("")}</div>`,
    peakUp,
    peakDown,
  };
}

/** 渲染各资源占用 Top 榜 */
export function renderTopList(
  tab: TopTab,
  snap: Snapshot,
  settings: UiSettings,
  limit = settings.topLimit,
): string {
  const raw = snap.top[tab] ?? [];
  const items = raw.slice(0, limit);
  if (items.length === 0) {
    return `<div class="empty-hint">等待下一次进程采样…</div>`;
  }
  const maxVal = Math.max(
    1,
    ...items.map((it) => (tab === "network" && it.value === 0 ? (it.secondary ?? 1) : it.value)),
  );
  return items
    .map((it, idx) => {
      const ratioBase = tab === "network" && it.value === 0 ? (it.secondary ?? 0) : it.value;
      const ratio = Math.max(0.04, Math.min(1, ratioBase / maxVal));
      let primary = "";
      let sub = "";
      switch (tab) {
        case "cpu":
          primary = `${it.value.toFixed(1)}%`;
          break;
        case "memory":
          primary = fmtBytes(it.value, 1);
          break;
        case "network":
          primary = it.value > 0 ? fmtRate(it.value, settings.netUnit) : fmtBytes(it.secondary ?? 0, 1);
          if (it.value > 0 && it.secondary) sub = `累计 ${fmtBytes(it.secondary, 1)}`;
          break;
        case "disk":
          primary = `${Math.round(it.value).toLocaleString()} 页`;
          break;
        case "power":
          primary = it.value.toFixed(1);
          break;
      }
      return `
        <div class="top-row">
          <div class="top-row-fill" style="transform:scaleX(${ratio.toFixed(3)})"></div>
          <span class="top-rank mono">${idx + 1}</span>
          <span class="top-name">
            <b title="${esc(it.name)}">${esc(it.name)}</b>
            ${it.pid > 0 ? `<span class="top-pid mono">#${it.pid}</span>` : ""}
          </span>
          <span class="top-val mono">${esc(primary)}${sub ? `<span class="top-sub">${esc(sub)}</span>` : ""}</span>
        </div>
      `;
    })
    .join("");
}
