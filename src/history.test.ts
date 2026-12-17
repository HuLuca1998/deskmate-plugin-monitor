import assert from "node:assert/strict";
import { test } from "node:test";
import { readMonitorSettings } from "./format.ts";
import {
  appendHistory,
  buildWidgetViews,
  restoreHistory,
  toHistoryPoint,
} from "./history.ts";
import type { SystemSnapshot } from "./types.ts";

const snap: SystemSnapshot = {
  timestampMs: 1_700_000_000_000,
  uptimeSeconds: 3600,
  chip: "Apple M4 Pro",
  loadAvg: [4.2, 3.8, 3.1],
  cpu: {
    totalPct: 34,
    userPct: 24,
    systemPct: 10,
    idlePct: 66,
    eCorePct: 58,
    pCorePct: 22,
    eCoreCount: 4,
    pCoreCount: 8,
    cores: [],
    freqGhz: 3.35,
    tempC: 72,
  },
  memory: {
    totalBytes: 64 * 1024 ** 3,
    usedBytes: 40 * 1024 ** 3,
    appBytes: 30 * 1024 ** 3,
    wiredBytes: 5 * 1024 ** 3,
    compressedBytes: 5 * 1024 ** 3,
    freeBytes: 24 * 1024 ** 3,
    swapUsedBytes: 0,
    swapTotalBytes: 0,
    pressurePct: 16,
    pressureLevel: "normal",
  },
  gpu: { available: true, usagePct: 21, memoryUsedBytes: 2 * 1024 ** 3 },
  disk: { readBps: 9000, writeBps: 851_000, volumes: [] },
  network: {
    rxBps: 233_000,
    txBps: 92_000,
    interfaceName: "en0",
    rxTotalBytes: 0,
    txTotalBytes: 0,
  },
  battery: { present: false, percent: 100, charging: false, pluggedIn: true },
  top: { cpu: [], memory: [], network: [], disk: [], power: [] },
};

test("history 缓存序列化、过期过滤与容量裁剪", () => {
  const now = snap.timestampMs;
  const fresh = toHistoryPoint(snap);
  const expired = { ...fresh, t: now - 40 * 60 * 1000 };
  const restored = restoreHistory([expired, fresh, { bad: true }], now);
  assert.equal(restored.length, 1);
  assert.equal(restored[0]?.cpuUser, 24);

  let list = restored;
  for (let i = 0; i < 10; i++) list = appendHistory(list, fresh, 5);
  assert.equal(list.length, 5);
});

test("buildWidgetViews：四款组件均产出合法 metrics 视图并遵守设置项", () => {
  const settings = readMonitorSettings({ memoryPrimary: "pressure", tempUnit: "celsius" });
  const views = buildWidgetViews(snap, [toHistoryPoint(snap)], settings);
  assert.equal(views.overview.shape, "metrics");
  assert.equal(views.overview.items.length, 4);
  assert.equal(views.overview.items[0]?.value, "34%");
  assert.equal(views.overview.items[2]?.label, "压力");
  assert.equal(views.cpu.items.length, 3);
  assert.equal(views.memory.items.length, 2);
  assert.equal(views.io.items.length, 2);
});
