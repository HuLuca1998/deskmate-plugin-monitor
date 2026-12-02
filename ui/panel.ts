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
let snapshot: Snapshot | undefined;
let history: HistoryPoint[] = [];
let settings: UiSettings = parseSettings(undefined);
let activeTopTab: TopTab = "cpu";
let dirty = false;
let rafId = 0;
let mounted = false;

const slots = new Map<string, HTMLElement>();

function ensureShell(): void {
  if (mounted) return;
  mounted = true;
  const tabsHtml = TOP_TABS.map(
    (tab) =>
      `<button type="button" class="top-tab ${activeTopTab === tab.id ? "active" : ""}" data-top="${tab.id}">${tab.label}</button>`,
  ).join("");

  root.innerHTML = `
    <div class="col">
      <section class="sec">
        <div class="card-head">
          <span class="card-title">CPU</span>
          <span class="card-meta mono" data-slot="cpu-meta"></span>
        </div>
        <div data-slot="cpu-body"></div>
      </section>

      <section class="sec sec-grow">
        <div class="card-head">
          <span class="card-title">Top 榜</span>
          <div class="top-tabs">${tabsHtml}</div>
        </div>
        <div class="top-list" data-slot="top-list"></div>
      </section>

      <div class="foot-meta" data-slot="foot-meta"></div>
    </div>

    <div class="col">
      <section class="sec" data-slot="mem-sec"></section>
      <section class="sec">
        <div class="card-head">
          <span class="card-title">GPU</span>
          <span class="card-meta mono" data-slot="gpu-meta"></span>
        </div>
        <div class="gpu-row" data-slot="gpu-row"></div>
      </section>
      <section class="sec">
        <div class="card-head">
          <span class="card-title">磁盘与网络</span>
          <span class="card-meta mono" data-slot="net-meta"></span>
        </div>
        <div data-slot="io-body"></div>
      </section>
    </div>
  `;
  slots.clear();
  for (const el of root.querySelectorAll<HTMLElement>("[data-slot]")) {
    const k = el.dataset.slot;
    if (k) slots.set(k, el);
  }
}

function setHtml(k: string, html: string): void {
  const el = slots.get(k);
  if (el) el.innerHTML = html;
}

function setText(k: string, text: string): void {
  const el = slots.get(k);
  if (el && el.textContent !== text) el.textContent = text;
}

function syncTabs(): void {
  for (const btn of root.querySelectorAll<HTMLElement>("[data-top]")) {
    btn.classList.toggle("active", btn.dataset.top === activeTopTab);
  }
}

function renderTopOnly(): void {
  if (!snapshot) return;
  syncTabs();
  setHtml("top-list", renderTopList(activeTopTab, snapshot, settings, 5));
}

function paint(): void {
  rafId = 0;
  if (document.visibilityState === "hidden") {
    dirty = true;
    return;
  }
  dirty = false;
  if (!snapshot) {
    if (!mounted) root.innerHTML = `<div class="empty-hint">正在采集本机系统资源…</div>`;
    return;
  }
  ensureShell();
  syncTabs();

  const s = snapshot;
  const hist = history.slice(-36);
  const memUsedPct =
    s.memory.totalBytes > 0
      ? Math.round((s.memory.usedBytes / s.memory.totalBytes) * 100)
      : 0;
  const appRatio = s.memory.totalBytes > 0 ? s.memory.appBytes / s.memory.totalBytes : 0;
  const wiredRatio = s.memory.totalBytes > 0 ? s.memory.wiredBytes / s.memory.totalBytes : 0;
  const compRatio = s.memory.totalBytes > 0 ? s.memory.compressedBytes / s.memory.totalBytes : 0;

  const cpuMeta = [
    s.cpu.freqGhz !== undefined ? `${s.cpu.freqGhz.toFixed(2)} GHz` : "",
    s.cpu.tempC !== undefined ? fmtTemp(s.cpu.tempC, settings.tempUnit) : "",
    `${Math.round(s.cpu.totalPct)}%`,
  ]
    .filter(Boolean)
    .join(" · ");
  setText("cpu-meta", cpuMeta);

  const coreRings = s.cpu.cores
    .map((c) =>
      renderRing({
        ratio: c.pct / 100,
        size: 19,
        stroke: 2.6,
        color: c.kind === "e" ? "var(--m-sys)" : "var(--m-user)",
        valueHtml: "",
        title: `${c.kind === "e" ? "能效核心" : "性能核心"} #${c.id + 1}: ${Math.round(c.pct)}%`,
      }),
    )
    .join("");

  setHtml(
    "cpu-body",
    `
      <div style="display:flex;flex-direction:column;gap:5px">
        ${renderCpuChart(hist, 36)}
        <div class="legend">
          <span class="legend-item"><i class="dot" style="background:var(--m-user)"></i>用户 <b class="mono">${Math.round(s.cpu.userPct)}%</b></span>
          <span class="legend-item"><i class="dot" style="background:var(--m-sys)"></i>系统 <b class="mono">${Math.round(s.cpu.systemPct)}%</b></span>
        </div>
        ${coreRings ? `<div class="cores-grid">${coreRings}</div>` : ""}
        ${
          s.cpu.eCoreCount > 0
            ? `<div class="kv-list">
                <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--m-sys)"></i>能效核心</span><span class="kv-val mono">${Math.round(s.cpu.eCorePct)}%</span></div>
                <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--m-user)"></i>性能核心</span><span class="kv-val mono">${Math.round(s.cpu.pCorePct)}%</span></div>
              </div>`
            : ""
        }
      </div>
    `,
  );

  setHtml("top-list", renderTopList(activeTopTab, s, settings, 5));
  setHtml(
    "foot-meta",
    `
      <div class="kv-row"><span class="kv-key">平均负载量</span><span class="kv-val mono">${s.loadAvg.map((n) => n.toFixed(2)).join(" ")}</span></div>
      <div class="kv-row"><span class="kv-key">电脑开启时间</span><span class="kv-val mono">${esc(fmtUptime(s.uptimeSeconds))}</span></div>
    `,
  );

  setHtml(
    "mem-sec",
    `
      <div class="mem-row">
        ${renderRing({
          ratio: s.memory.pressurePct / 100,
          size: 82,
          stroke: 6,
          color: pressureColor(s.memory.pressureLevel),
          valueHtml: `<span style="font-size:17px">${Math.round(s.memory.pressurePct)}%</span>`,
          labelHtml: `<span style="font-size:8.5px">PRESSURE</span>`,
        })}
        ${renderMemoryRing({
          size: 82,
          stroke: 6,
          appRatio,
          wiredRatio,
          compRatio,
          usedPct: memUsedPct,
        })}
      </div>
      <div class="kv-list">
        <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--m-user)"></i>App 内存</span><span class="kv-val mono">${esc(fmtBytes(s.memory.appBytes))}</span></div>
        <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--m-sys)"></i>联动内存</span><span class="kv-val mono">${esc(fmtBytes(s.memory.wiredBytes))}</span></div>
        <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--m-warn)"></i>已压缩</span><span class="kv-val mono">${esc(fmtBytes(s.memory.compressedBytes))}</span></div>
        <div class="kv-row"><span class="kv-key"><i class="dot" style="background:var(--muted-foreground)"></i>可用</span><span class="kv-val mono">${esc(fmtBytes(s.memory.freeBytes))}</span></div>
      </div>
    `,
  );

  const gpuUsage = s.gpu.usagePct ?? 0;
  const gpuMemPct = s.gpu.memoryPct ?? 0;
  const thirdGpu =
    s.gpu.tempC !== undefined
      ? { ratio: Math.min(1, s.gpu.tempC / 105), val: fmtTemp(s.gpu.tempC, settings.tempUnit), lbl: "温度" }
      : { ratio: (s.gpu.rendererPct ?? 0) / 100, val: `${Math.round(s.gpu.rendererPct ?? 0)}%`, lbl: "渲染" };
  const fourthGpu =
    s.gpu.freqGhz !== undefined
      ? { ratio: Math.min(1, s.gpu.freqGhz / 1.6), val: s.gpu.freqGhz.toFixed(2), lbl: "GHz" }
      : { ratio: (s.gpu.tilerPct ?? 0) / 100, val: `${Math.round(s.gpu.tilerPct ?? 0)}%`, lbl: "图块" };

  setText(
    "gpu-meta",
    s.gpu.memoryUsedBytes !== undefined ? fmtBytes(s.gpu.memoryUsedBytes) : "—",
  );
  setHtml(
    "gpu-row",
    `
      ${renderRing({
        ratio: gpuUsage / 100,
        size: 54,
        stroke: 4.5,
        color: "var(--m-user)",
        valueHtml: `<span style="font-size:11px">${Math.round(gpuUsage)}%</span>`,
        labelHtml: `<span style="font-size:8px">GPU</span>`,
      })}
      ${renderRing({
        ratio: gpuMemPct / 100,
        size: 54,
        stroke: 4.5,
        color: "var(--m-sys)",
        valueHtml: `<span style="font-size:11px">${Math.round(gpuMemPct)}%</span>`,
        labelHtml: `<span style="font-size:8px">显存</span>`,
      })}
      ${renderRing({
        ratio: thirdGpu.ratio,
        size: 54,
        stroke: 4.5,
        color: "var(--m-warn)",
        valueHtml: `<span style="font-size:10.5px">${esc(thirdGpu.val)}</span>`,
        labelHtml: `<span style="font-size:8px">${thirdGpu.lbl}</span>`,
      })}
      ${renderRing({
        ratio: fourthGpu.ratio,
        size: 54,
        stroke: 4.5,
        color: "var(--m-ok)",
        valueHtml: `<span style="font-size:10.5px">${esc(fourthGpu.val)}</span>`,
        labelHtml: `<span style="font-size:8px">${fourthGpu.lbl}</span>`,
      })}
    `,
  );

  const diskChart = renderBidirChart(
    hist.map((h) => h.diskR),
    hist.map((h) => h.diskW),
    "disk",
    34,
  );
  setText(
    "net-meta",
    `${s.network.interfaceName}${s.network.localIp ? ` · ${s.network.localIp}` : ""}`,
  );
  setHtml(
    "io-body",
    `
      <div style="display:flex;flex-direction:column;gap:5px">
        <div class="io-pair mono">
          <span><i class="dot" style="background:var(--m-sys)"></i> 读 <b>${esc(fmtRate(s.disk.readBps))}</b></span>
          <span><i class="dot" style="background:var(--m-user)"></i> 写 <b>${esc(fmtRate(s.disk.writeBps))}</b></span>
        </div>
        ${diskChart.html}
        <div class="kv-row mono" style="font-size:10.5px;color:var(--muted-foreground)">
          <span><i class="dot" style="background:var(--m-user);margin-right:4px"></i>↓ ${esc(fmtRate(s.network.rxBps, settings.netUnit))}</span>
          <span><i class="dot" style="background:var(--m-ok);margin-right:4px"></i>↑ ${esc(fmtRate(s.network.txBps, settings.netUnit))}</span>
        </div>
      </div>
    `,
  );
}

function scheduleRender(): void {
  if (document.visibilityState === "hidden") {
    dirty = true;
    return;
  }
  if (!rafId) rafId = requestAnimationFrame(paint);
}

root.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-top]");
  const tab = btn?.dataset.top as TopTab | undefined;
  if (tab && tab !== activeTopTab) {
    activeTopTab = tab;
    renderTopOnly();
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && dirty) scheduleRender();
});

async function boot(): Promise<void> {
  const ctx = await connect();
  settings = parseSettings(ctx.settings.get());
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
