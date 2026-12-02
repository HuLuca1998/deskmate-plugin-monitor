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

function render(): void {
  if (document.visibilityState === "hidden") {
    dirty = true;
    return;
  }
  dirty = false;
  if (!snapshot) {
    root.innerHTML = `<div class="empty-hint">正在采集…</div>`;
    return;
  }
  const s = snapshot;
  const cpuPct = Math.round(s.cpu.totalPct);
  const gpuPct = s.gpu.available ? Math.round(s.gpu.usagePct ?? 0) : 0;
  const memUsedPct =
    s.memory.totalBytes > 0
      ? Math.round((s.memory.usedBytes / s.memory.totalBytes) * 100)
      : 0;
  const pressPct = Math.round(s.memory.pressurePct);

  root.innerHTML = `
    <div class="hud-rings">
      ${renderRing({
        ratio: cpuPct / 100,
        size: 62,
        stroke: 5,
        color: cpuPct >= 85 ? "var(--m-danger)" : cpuPct >= 65 ? "var(--m-warn)" : "var(--m-user)",
        valueHtml: `<span style="font-size:13px">${cpuPct}%</span>`,
        labelHtml: `<span style="font-size:9px">${s.cpu.tempC !== undefined ? esc(fmtTemp(s.cpu.tempC, settings.tempUnit)) : "CPU"}</span>`,
      })}
      ${renderRing({
        ratio: gpuPct / 100,
        size: 62,
        stroke: 5,
        color: "var(--m-sys)",
        valueHtml: `<span style="font-size:13px">${s.gpu.available ? `${gpuPct}%` : "—"}</span>`,
        labelHtml: `<span style="font-size:9px">GPU</span>`,
      })}
      ${renderRing({
        ratio: pressPct / 100,
        size: 62,
        stroke: 5,
        color: pressureColor(s.memory.pressureLevel),
        valueHtml: `<span style="font-size:13px">${pressPct}%</span>`,
        labelHtml: `<span style="font-size:9px">压力</span>`,
      })}
      ${renderRing({
        ratio: memUsedPct / 100,
        size: 62,
        stroke: 5,
        color: "var(--m-user)",
        valueHtml: `<span style="font-size:13px">${memUsedPct}%</span>`,
        labelHtml: `<span style="font-size:9px">内存</span>`,
      })}
    </div>
    <div class="hud-strip mono">
      <div class="hud-io"><span>↓</span><b>${esc(fmtRate(s.network.rxBps, settings.netUnit))}</b></div>
      <div class="hud-io"><span>↑</span><b>${esc(fmtRate(s.network.txBps, settings.netUnit))}</b></div>
      <div class="hud-io"><span>读</span><b>${esc(fmtRate(s.disk.readBps))}</b></div>
      <div class="hud-io"><span>写</span><b>${esc(fmtRate(s.disk.writeBps))}</b></div>
    </div>
    <div class="hud-foot mono">
      <span>${esc(s.chip)}</span>
      <span>开机 ${esc(fmtUptime(s.uptimeSeconds))}</span>
    </div>
  `;
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && dirty) render();
});

async function boot(): Promise<void> {
  const ctx = await connect();
  settings = parseSettings(ctx.settings.get());
  ctx.settings.onChange((v) => {
    settings = parseSettings(v);
    render();
  });
  ctx.system.onSnapshot((raw) => {
    snapshot = raw as unknown as Snapshot;
    render();
  });
  try {
    snapshot = (await ctx.system.snapshot()) as unknown as Snapshot;
    render();
  } catch {
    render();
  }
}

void boot();
