import assert from "node:assert/strict";
import test from "node:test";
import { overview, readTopResource, recentTrend, topProcesses } from "./tools.ts";
import type { HistoryPoint, SystemSnapshot } from "./types.ts";

const snap = {
  timestampMs: 1000,
  uptimeSeconds: 3600,
  chip: "M9",
  loadAvg: [1.234, 1, 1],
  cpu: { totalPct: 42.26, userPct: 30, systemPct: 12.26, idlePct: 57.74, eCorePct: 20, pCorePct: 60, eCoreCount: 4, pCoreCount: 8, cores: [] },
  memory: { totalBytes: 16e9, usedBytes: 8e9, appBytes: 0, wiredBytes: 0, compressedBytes: 0, freeBytes: 8e9, swapUsedBytes: 0, swapTotalBytes: 0, pressurePct: 35, pressureLevel: "normal" },
  gpu: { available: false },
  disk: { readBps: 0, writeBps: 0, volumes: [] },
  network: { rxBps: 0, txBps: 0, interfaceName: "en0", rxTotalBytes: 0, txTotalBytes: 0 },
  battery: { present: false, percent: 0, charging: false, pluggedIn: true },
  top: {
    cpu: Array.from({ length: 30 }, (_, i) => ({ pid: i, name: `p${i}`, value: 30 - i })),
    memory: [{ pid: 1, name: "a", value: 2e9 }],
    network: [],
    disk: [],
    power: [],
  },
} as unknown as SystemSnapshot;

test("总览：数取一位小数，没有 GPU、没有电池时如实说", () => {
  const o = overview(snap) as { cpu: { totalPct: number }; gpu: unknown; battery: unknown; loadAvg: number[] };
  assert.equal(o.cpu.totalPct, 42.3);
  assert.deepEqual(o.loadAvg, [1.23, 1, 1]);
  assert.deepEqual(o.gpu, { available: false });
  assert.deepEqual(o.battery, { present: false });
});

test("Top 榜：条数夹在 1～20，按资源换单位", () => {
  const r = topProcesses(snap, "cpu", 99) as { processes: { value: string }[] };
  assert.equal(r.processes.length, 20);
  assert.equal(r.processes[0]?.value, "30%");
  assert.equal((topProcesses(snap, "cpu", 0) as { processes: unknown[] }).processes.length, 1);
  assert.equal(readTopResource("gpu"), "cpu");
});

test("最近走势：只算窗口里的点，算平均和峰值", () => {
  const p = (t: number, cpu: number): HistoryPoint => ({
    t, cpuUser: cpu, cpuSys: 0, memPress: 10, memUsed: 0, gpu: 0, diskR: 0, diskW: 0, netRx: 0, netTx: 0,
  });
  const now = 10 * 60_000;
  const r = recentTrend([p(0, 100), p(now - 30_000, 20), p(now, 40)], 1, now) as {
    samples: number;
    cpuPct: { avg: number; max: number };
  };
  assert.equal(r.samples, 2);
  assert.deepEqual(r.cpuPct, { avg: 30, max: 40 });
  assert.deepEqual(recentTrend([], 3, now), { minutes: 3, samples: 0 });
});
