import { connect } from "/__deskmate/sdk.js";
import {
  esc,
  fmtBytes,
  fmtRate,
  fmtTemp,
  fmtUptime,
  type HistoryPoint,
  parseSettings,
  pointFromSnapshot,
  pressureColor,
  renderBidirChart,
  renderCpuChart,
  renderMemoryRing,
  renderRing,
  renderTopList,
  type Snapshot,
  TOP_TABS,
  type TopTab,
  type UiSettings,
} from "./shared.ts";

const root = document.getElementById("app") as HTMLElement;

const ICON_PIN_HUD = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/></svg>`;

let snapshot: Snapshot | undefined;
let history: HistoryPoint[] = [];
let settings: UiSettings = parseSettings(undefined);
let activeTopTab: TopTab = "cpu";
let windowSec = 180;
let dirty = false;
let rafId = 0;
let mounted = false;
let openHudFn: (() => void) | undefined;

const slots = new Map<string, HTMLElement>();

function slot(name: string): HTMLElement | undefined {
  return slots.get(name);
}

function setHtml(name: string, html: string): void {
  const el = slot(name);
  if (el) el.innerHTML = html;
}

function setText(name: string, text: string): void {
  const el = slot(name);
  if (el && el.textContent !== text) el.textContent = text;
}

function filteredHistory(): HistoryPoint[] {
  const cutoff = Date.now() - windowSec * 1000;
  const list = history.filter((h) => h.t >= cutoff);
  return list.length > 0 ? list : history.slice(-60);
}

/** 仅挂载一次外框与交互栏，后续每秒刷新只局部更新 data-slot，彻底消除整页重绘与滚动抖动 */
function ensureShell(): void {
  if (mounted) return;
  mounted = true;
  const winBtns = [
    { sec: 60, label: "1m" },
    { sec: 180, label: "3m" },
    { sec: 600, label: "10m" },
  ]
    .map(
      (w) =>
        `<button type="button" class="top-tab ${windowSec === w.sec ? "active" : ""}" data-win="${w.sec}">${w.label}</button>`,
    )
    .join("");

  const topTabsHtml = TOP_TABS.map(
    (tab) =>
      `<button type="button" class="top-tab ${activeTopTab === tab.id ? "active" : ""}" data-top="${tab.id}">${tab.label}</button>`,
  ).join("");

  root.innerHTML = `
    <header class="topbar">
      <div class="hw-meta" data-slot="hw-meta"></div>
      <div class="topbar-actions">
        <div class="top-tabs" role="tablist" aria-label="时间窗">${winBtns}</div>
        <button type="button" class="icon-btn" id="open-hud" title="打开桌面资源浮窗" aria-label="打开桌面资源浮窗">${ICON_PIN_HUD}</button>
      </div>
    </header>

    <section class="bento">
      <article class="card">
        <div class="card-head">
          <span class="card-title">CPU</span>
          <span class="card-meta mono" data-slot="cpu-meta"></span>
        </div>
        <div data-slot="cpu-body"></div>
      </article>

      <article class="card">
        <div class="card-head">
          <span class="card-title">内存</span>
          <span class="card-meta mono" data-slot="mem-meta"></span>
        </div>
        <div data-slot="mem-body"></div>
      </article>

      <article class="card">
        <div class="card-head">
          <span class="card-title">GPU 与电源</span>
          <span class="card-meta mono" data-slot="gpu-meta"></span>
        </div>
        <div data-slot="gpu-body"></div>
      </article>

      <article class="card">
        <div class="card-head">
          <span class="card-title">网络</span>
          <span class="card-meta mono" data-slot="net-meta"></span>
        </div>
        <div data-slot="net-body"></div>
      </article>

      <article class="card">
        <div class="card-head">
          <span class="card-title">磁盘与卷空间</span>
          <span class="card-meta mono" data-slot="disk-meta"></span>
        </div>
        <div data-slot="disk-body"></div>
      </article>

      <article class="card">
        <div class="top-header">
          <span class="card-title">各资源占用 Top 榜</span>
          <div class="top-tabs" role="tablist" aria-label="资源维度">${topTabsHtml}</div>
        </div>
        <div class="top-list" data-slot="top-list"></div>
      </article>
    </section>
  `;

  slots.clear();
  for (const el of root.querySelectorAll<HTMLElement>("[data-slot]")) {
    const k = el.dataset.slot;
    if (k) slots.set(k, el);
  }
}

function syncTabClasses(): void {
  for (const btn of root.querySelectorAll<HTMLElement>("[data-top]")) {
    btn.classList.toggle("active", btn.dataset.top === activeTopTab);
  }
  for (const btn of root.querySelectorAll<HTMLElement>("[data-win]")) {
    btn.classList.toggle("active", Number(btn.dataset.win) === windowSec);
  }
}

function renderTopOnly(): void {
  if (!snapshot) return;
  syncTabClasses();
  setHtml("top-list", renderTopList(activeTopTab, snapshot, settings));
}

function paint(): void {
  rafId = 0;
  if (document.visibilityState === "hidden") {
    dirty = true;
    return;
  }
  dirty = false;
  if (!snapshot) {
    if (!mounted) {
      root.innerHTML = `<div class="card"><div class="empty-hint">正在采集本机系统资源…</div></div>`;
    }
    return;
  }
  ensureShell();
  syncTabClasses();

  const s = snapshot;
  const hist = filteredHistory();
  const memUsedPct =
    s.memory.totalBytes > 0
      ? Math.round((s.memory.usedBytes / s.memory.totalBytes) * 100)
      : 0;
  const appRatio = s.memory.totalBytes > 0 ? s.memory.appBytes / s.memory.totalBytes : 0;
  const wiredRatio = s.memory.totalBytes > 0 ? s.memory.wiredBytes / s.memory.totalBytes : 0;
  const compRatio = s.memory.totalBytes > 0 ? s.memory.compressedBytes / s.memory.totalBytes : 0;

  setHtml(
    "hw-meta",
    `
      <span class="chip-badge">${esc(s.chip)}</span>
      <span class="mono">开机 ${esc(fmtUptime(s.uptimeSeconds))}</span>
      <span class="mono">负载 ${s.loadAvg.map((n) => n.toFixed(2)).join(" · ")}</span>
      ${s.totalPowerW !== undefined ? `<span class="mono">整机 ${s.totalPowerW.toFixed(1)} W</span>` : ""}
    `,
  );

  const cpuHeaderMeta = [
    s.cpu.freqGhz !== undefined ? `${s.cpu.freqGhz.toFixed(2)} GHz` : "",
    s.cpu.tempC !== undefined ? fmtTemp(s.cpu.tempC, settings.tempUnit) : "",
    s.cpu.powerW !== undefined ? `${s.cpu.powerW.toFixed(1)} W` : "",
    `${Math.round(s.cpu.totalPct)}%`,
  ]
    .filter(Boolean)
    .join(" · ");
  setText("cpu-meta", cpuHeaderMeta);

  const coreRings = s.cpu.cores
    .map((c) =>
      renderRing({
        ratio: c.pct / 100,
        size: 22,
        stroke: 2.8,
        color: c.kind === "e" ? "var(--m-sys)" : "var(--m-user)",
        valueHtml: "",
        title: `${c.kind === "e" ? "能效核心" : "性能核心"} #${c.id + 1}: ${Math.round(c.pct)}%`,
      }),
    )
    .join("");

  setHtml(
    "cpu-body",
    `
      <div style="display:flex;flex-direction:column;gap:8px">
        ${renderCpuChart(hist, 44)}
        <div class="legend">
          <span class="legend-item"><i class="dot" style="background:var(--m-user)"></i>用户 <b class="mono">${Math.round(s.cpu.userPct)}%</b></span>
          <span class="legend-item"><i class="dot" style="background:var(--m-sys)"></i>系统 <b class="mono">${Math.round(s.cpu.systemPct)}%</b></span>
          <span class="legend-item">空闲 <b class="mono">${Math.round(s.cpu.idlePct)}%</b></span>
        </div>
        ${coreRings ? `<div class="cores-grid">${coreRings}</div>` : ""}
        ${
          s.cpu.eCoreCount > 0
            ? `<div class="kv-list">
                <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--m-sys)"></i>能效核心 (${s.cpu.eCoreCount})</span><span class="kv-val mono">${Math.round(s.cpu.eCorePct)}%</span></div>
                <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--m-user)"></i>性能核心 (${s.cpu.pCoreCount})</span><span class="kv-val mono">${Math.round(s.cpu.pCorePct)}%</span></div>
              </div>`
            : ""
        }
      </div>
    `,
  );

  setText(
    "mem-meta",
    `${fmtBytes(s.memory.usedBytes)} / ${fmtBytes(s.memory.totalBytes, 0)}`,
  );
  setHtml(
    "mem-body",
    `
      <div style="display:flex;flex-direction:column;gap:8px">
        <div class="mem-gauges">
          ${renderRing({
            ratio: s.memory.pressurePct / 100,
            size: 90,
            stroke: 6.5,
            color: pressureColor(s.memory.pressureLevel),
            valueHtml: `<span style="font-size:19px">${Math.round(s.memory.pressurePct)}%</span>`,
            labelHtml: `<span style="font-size:9px">PRESSURE</span>`,
          })}
          ${renderMemoryRing({
            size: 90,
            stroke: 6.5,
            appRatio,
            wiredRatio,
            compRatio,
            usedPct: memUsedPct,
          })}
        </div>
        <div class="kv-list">
          <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--m-user)"></i>App 内存</span><span class="kv-val mono">${esc(fmtBytes(s.memory.appBytes))}</span></div>
          <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--m-sys)"></i>联动内存 (Wired)</span><span class="kv-val mono">${esc(fmtBytes(s.memory.wiredBytes))}</span></div>
          <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--m-warn)"></i>已压缩</span><span class="kv-val mono">${esc(fmtBytes(s.memory.compressedBytes))}</span></div>
          <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--muted-foreground)"></i>可用${s.memory.swapUsedBytes > 0 ? ` · Swap ${esc(fmtBytes(s.memory.swapUsedBytes))}` : ""}</span><span class="kv-val mono">${esc(fmtBytes(s.memory.freeBytes))}</span></div>
        </div>
      </div>
    `,
  );

  const gpuUsage = s.gpu.usagePct ?? 0;
  const gpuMemPct = s.gpu.memoryPct ?? 0;
  const thirdGpu =
    s.gpu.tempC !== undefined
      ? { ratio: Math.min(1, s.gpu.tempC / 105), val: fmtTemp(s.gpu.tempC, settings.tempUnit), lbl: "温度", color: "var(--m-warn)" }
      : { ratio: (s.gpu.rendererPct ?? 0) / 100, val: `${Math.round(s.gpu.rendererPct ?? 0)}%`, lbl: "渲染", color: "var(--m-user)" };
  const fourthGpu =
    s.gpu.freqGhz !== undefined
      ? { ratio: Math.min(1, s.gpu.freqGhz / 1.6), val: `${s.gpu.freqGhz.toFixed(2)}`, lbl: "GHz", color: "var(--m-ok)" }
      : { ratio: (s.gpu.tilerPct ?? 0) / 100, val: `${Math.round(s.gpu.tilerPct ?? 0)}%`, lbl: "图块", color: "var(--m-sys)" };
  const battTime =
    s.battery.timeRemainingMin !== undefined
      ? `${Math.floor(s.battery.timeRemainingMin / 60)} 小时 ${s.battery.timeRemainingMin % 60} 分`
      : s.battery.pluggedIn
        ? "交流电源供电"
        : "估算中";

  setText(
    "gpu-meta",
    s.gpu.memoryUsedBytes !== undefined
      ? `显存 ${fmtBytes(s.gpu.memoryUsedBytes)}`
      : s.gpu.available
        ? "Apple GPU"
        : "不可用",
  );
  setHtml(
    "gpu-body",
    `
      <div style="display:flex;flex-direction:column;gap:8px">
        <div class="gpu-gauges">
          ${renderRing({
            ratio: gpuUsage / 100,
            size: 62,
            stroke: 4.8,
            color: "var(--m-user)",
            valueHtml: `<span style="font-size:13px">${Math.round(gpuUsage)}%</span>`,
            labelHtml: `<span style="font-size:9px">GPU</span>`,
          })}
          ${renderRing({
            ratio: gpuMemPct / 100,
            size: 62,
            stroke: 4.8,
            color: "var(--m-sys)",
            valueHtml: `<span style="font-size:13px">${Math.round(gpuMemPct)}%</span>`,
            labelHtml: `<span style="font-size:9px">显存</span>`,
          })}
          ${renderRing({
            ratio: thirdGpu.ratio,
            size: 62,
            stroke: 4.8,
            color: thirdGpu.color,
            valueHtml: `<span style="font-size:12.5px">${esc(thirdGpu.val)}</span>`,
            labelHtml: `<span style="font-size:9px">${thirdGpu.lbl}</span>`,
          })}
          ${renderRing({
            ratio: fourthGpu.ratio,
            size: 62,
            stroke: 4.8,
            color: fourthGpu.color,
            valueHtml: `<span style="font-size:12.5px">${esc(fourthGpu.val)}</span>`,
            labelHtml: `<span style="font-size:9px">${fourthGpu.lbl}</span>`,
          })}
        </div>
        <div class="kv-list">
          <div class="kv-row"><span class="kv-key">电源与电池</span><span class="kv-val mono">${s.battery.present ? `${s.battery.percent}% · ${esc(battTime)}` : "交流电源供电 (桌面 Mac)"}</span></div>
          ${
            s.battery.present
              ? `<div class="kv-row"><span class="kv-key">电池健康 / 循环</span><span class="kv-val mono">${s.battery.healthPct !== undefined ? `${s.battery.healthPct}%` : "—"} · ${s.battery.cycleCount ?? "—"} 次</span></div>`
              : s.gpu.memoryAllocBytes !== undefined
                ? `<div class="kv-row"><span class="kv-key">GPU 已分配统一内存</span><span class="kv-val mono">${esc(fmtBytes(s.gpu.memoryAllocBytes))}</span></div>`
                : ""
          }
        </div>
      </div>
    `,
  );

  const netChart = renderBidirChart(
    hist.map((h) => h.netRx),
    hist.map((h) => h.netTx),
    "net",
    40,
  );
  setText(
    "net-meta",
    `${s.network.interfaceName}${s.network.localIp ? ` · ${s.network.localIp}` : ""}`,
  );
  setHtml(
    "net-body",
    `
      <div style="display:flex;flex-direction:column;gap:8px">
        <div class="io-heads">
          <div class="io-stat">
            <b class="mono">${esc(fmtRate(s.network.rxBps, settings.netUnit))}</b>
            <span><i class="dot" style="background:var(--m-user)"></i>下载 · 峰值 ${esc(fmtRate(netChart.peakUp, settings.netUnit))}</span>
          </div>
          <div class="io-stat">
            <b class="mono">${esc(fmtRate(s.network.txBps, settings.netUnit))}</b>
            <span><i class="dot" style="background:var(--m-ok)"></i>上传 · 峰值 ${esc(fmtRate(netChart.peakDown, settings.netUnit))}</span>
          </div>
        </div>
        ${netChart.html}
        <div class="legend mono">
          <span>累计下载 ${esc(fmtBytes(s.network.rxTotalBytes, 1))}</span>
          <span>累计上传 ${esc(fmtBytes(s.network.txTotalBytes, 1))}</span>
        </div>
      </div>
    `,
  );

  const diskChart = renderBidirChart(
    hist.map((h) => h.diskR),
    hist.map((h) => h.diskW),
    "disk",
    40,
  );
  const volumesHtml = s.disk.volumes
    .map(
      (v) => `
      <div class="vol-item">
        <div class="kv-row">
          <span class="kv-key">${esc(v.name)}</span>
          <span class="kv-val mono">${Math.round(v.usedPct)}% · 可用 ${esc(fmtBytes(v.freeBytes, 1))} / ${esc(fmtBytes(v.totalBytes, 0))}</span>
        </div>
        <div class="vol-bar-track">
          <div class="vol-bar-fill" style="transform:scaleX(${(v.usedPct / 100).toFixed(3)});background:${v.usedPct >= 88 ? "var(--m-danger)" : v.usedPct >= 75 ? "var(--m-warn)" : "var(--m-user)"}"></div>
        </div>
      </div>
    `,
    )
    .join("");
  setText(
    "disk-meta",
    `读峰 ${fmtRate(diskChart.peakUp)} · 写峰 ${fmtRate(diskChart.peakDown)}`,
  );
  setHtml(
    "disk-body",
    `
      <div style="display:flex;flex-direction:column;gap:8px">
        <div class="io-heads">
          <div class="io-stat">
            <b class="mono">${esc(fmtRate(s.disk.readBps))}</b>
            <span><i class="dot" style="background:var(--m-sys)"></i>读取</span>
          </div>
          <div class="io-stat">
            <b class="mono">${esc(fmtRate(s.disk.writeBps))}</b>
            <span><i class="dot" style="background:var(--m-user)"></i>写入</span>
          </div>
        </div>
        ${diskChart.html}
        ${volumesHtml ? `<div class="vol-list">${volumesHtml}</div>` : ""}
      </div>
    `,
  );

  setHtml("top-list", renderTopList(activeTopTab, s, settings));
}

function scheduleRender(): void {
  if (document.visibilityState === "hidden") {
    dirty = true;
    return;
  }
  if (!rafId) rafId = requestAnimationFrame(paint);
}

root.addEventListener("click", (e) => {
  const target = (e.target as HTMLElement | null)?.closest<HTMLElement>(
    "[data-top], [data-win], #open-hud",
  );
  if (!target) return;
  if (target.id === "open-hud") {
    openHudFn?.();
    return;
  }
  const topTab = target.dataset.top as TopTab | undefined;
  if (topTab && topTab !== activeTopTab) {
    activeTopTab = topTab;
    renderTopOnly();
    return;
  }
  const win = Number(target.dataset.win);
  if ((win === 60 || win === 180 || win === 600) && win !== windowSec) {
    windowSec = win;
    scheduleRender();
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && dirty) scheduleRender();
});

async function boot(): Promise<void> {
  const ctx = await connect();
  settings = parseSettings(ctx.settings.get());
  windowSec = settings.historyWindowSec;
  openHudFn = () => void ctx.desktop.open("hud");

  const cached = await ctx.cache.read("history").catch(() => null);
  if (Array.isArray(cached)) {
    history = cached.filter((p): p is HistoryPoint => typeof p === "object" && p !== null);
  }

  ctx.settings.onChange((v) => {
    settings = parseSettings(v);
    scheduleRender();
  });

  ctx.cache.onCleared(() => {
    history = [];
    scheduleRender();
  });

  ctx.system.onSnapshot((raw) => {
    snapshot = raw as unknown as Snapshot;
    history.push(pointFromSnapshot(snapshot));
    if (history.length > 400) history = history.slice(-400);
    scheduleRender();
  });

  try {
    snapshot = (await ctx.system.snapshot()) as unknown as Snapshot;
    history.push(pointFromSnapshot(snapshot));
    scheduleRender();
  } catch {
    scheduleRender();
  }
}

void boot();
