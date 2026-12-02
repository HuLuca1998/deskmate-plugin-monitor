import { connect } from "/__deskmate/sdk.js";
import {
  esc,
  fmtRate,
  fmtTemp,
  fmtUptime,
  parseSettings,
  pressureColor,
  renderRing,
  type Snapshot,
  type UiSettings,
} from "./shared.ts";

const root = document.getElementById("app") as HTMLElement;
let snapshot: Snapshot | undefined;
let settings: UiSettings = parseSettings(undefined);
let dirty = false;
let rafId = 0;
let mounted = false;

const slots = new Map<string, HTMLElement>();

function ensureShell(): void {
  if (mounted) return;
  mounted = true;
  root.innerHTML = `
    <div class="hud-rings" data-slot="rings"></div>
    <div class="hud-strip mono">
      <div class="hud-io"><span class="hud-io-lbl"><i class="dot" style="background:var(--m-user)"></i>↓</span><b data-slot="rx">—</b></div>
      <div class="hud-io"><span class="hud-io-lbl"><i class="dot" style="background:var(--m-ok)"></i>↑</span><b data-slot="tx">—</b></div>
      <div class="hud-io"><span class="hud-io-lbl"><i class="dot" style="background:var(--m-sys)"></i>读</span><b data-slot="dr">—</b></div>
      <div class="hud-io"><span class="hud-io-lbl"><i class="dot" style="background:var(--m-user)"></i>写</span><b data-slot="dw">—</b></div>
    </div>
    <div class="hud-foot mono">
      <span data-slot="chip"></span>
      <span data-slot="up"></span>
    </div>
  `;
  slots.clear();
  for (const el of root.querySelectorAll<HTMLElement>("[data-slot]")) {
    const k = el.dataset.slot;
    if (k) slots.set(k, el);
  }
}

function setText(k: string, text: string): void {
  const el = slots.get(k);
  if (el && el.textContent !== text) el.textContent = text;
}

function paint(): void {
  rafId = 0;
  if (document.visibilityState === "hidden") {
    dirty = true;
    return;
  }
  dirty = false;
  if (!snapshot) {
    if (!mounted) root.innerHTML = `<div class="empty-hint">正在采集…</div>`;
    return;
  }
  ensureShell();
  const s = snapshot;
  const cpuPct = Math.round(s.cpu.totalPct);
  const gpuPct = s.gpu.available ? Math.round(s.gpu.usagePct ?? 0) : 0;
  const memUsedPct =
    s.memory.totalBytes > 0
      ? Math.round((s.memory.usedBytes / s.memory.totalBytes) * 100)
      : 0;
  const pressPct = Math.round(s.memory.pressurePct);

  const ringsEl = slots.get("rings");
  if (ringsEl) {
    ringsEl.innerHTML = `
      ${renderRing({
        ratio: cpuPct / 100,
        size: 60,
        stroke: 5,
        color: cpuPct >= 85 ? "var(--m-danger)" : cpuPct >= 65 ? "var(--m-warn)" : "var(--m-user)",
        valueHtml: `<span style="font-size:13px">${cpuPct}%</span>`,
        labelHtml: `<span style="font-size:9px">${s.cpu.tempC !== undefined ? esc(fmtTemp(s.cpu.tempC, settings.tempUnit)) : "CPU"}</span>`,
      })}
      ${renderRing({
        ratio: gpuPct / 100,
        size: 60,
        stroke: 5,
        color: "var(--m-sys)",
        valueHtml: `<span style="font-size:13px">${s.gpu.available ? `${gpuPct}%` : "—"}</span>`,
        labelHtml: `<span style="font-size:9px">GPU</span>`,
      })}
      ${renderRing({
        ratio: pressPct / 100,
        size: 60,
        stroke: 5,
        color: pressureColor(s.memory.pressureLevel),
        valueHtml: `<span style="font-size:13px">${pressPct}%</span>`,
        labelHtml: `<span style="font-size:9px">压力</span>`,
      })}
      ${renderRing({
        ratio: memUsedPct / 100,
        size: 60,
        stroke: 5,
        color: "var(--m-user)",
        valueHtml: `<span style="font-size:13px">${memUsedPct}%</span>`,
        labelHtml: `<span style="font-size:9px">内存</span>`,
      })}
    `;
  }
  setText("rx", fmtRate(s.network.rxBps, settings.netUnit));
  setText("tx", fmtRate(s.network.txBps, settings.netUnit));
  setText("dr", fmtRate(s.disk.readBps));
  setText("dw", fmtRate(s.disk.writeBps));
  setText("chip", s.chip);
  setText("up", `开机 ${fmtUptime(s.uptimeSeconds)}`);
}

function scheduleRender(): void {
  if (document.visibilityState === "hidden") {
    dirty = true;
    return;
  }
  if (!rafId) rafId = requestAnimationFrame(paint);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && dirty) scheduleRender();
});

async function boot(): Promise<void> {
  const ctx = await connect();
  settings = parseSettings(ctx.settings.get());
  ctx.settings.onChange((v) => {
    settings = parseSettings(v);
    scheduleRender();
  });
  ctx.system.onSnapshot((raw) => {
    snapshot = raw as unknown as Snapshot;
    scheduleRender();
  });
  try {
    snapshot = (await ctx.system.snapshot()) as unknown as Snapshot;
    scheduleRender();
  } catch {
    scheduleRender();
  }
}

void boot();
