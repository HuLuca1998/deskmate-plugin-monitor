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

for (const modern of [true, false]) {
  test(`后台共享与收尾：${modern ? "1.6" : "旧宿主"}`, async () => {
    const { activate } = await import("./main.ts");
    let request: (() => void) | undefined;
    let dispose: (() => void | Promise<void>) | undefined;
    let receive: ((s: SystemSnapshot) => void) | undefined;
    let clear: (() => void) | undefined;
    const broadcasts: unknown[] = [];
    const writes: unknown[] = [];
    let widgetUpdates = 0;
    let rejectFirstChunk = false;
    const initial = { ...snap, timestampMs: Date.now() };
    const ctx = {
      settings: { get: () => ({}), onChange: () => () => {} },
      cache: {
        read: async () => [toHistoryPoint(initial)],
        write: async (key: string, value: unknown) => { writes.push([key, value]); },
        onCleared: (fn: () => void) => { clear = fn; return () => {}; },
      },
      widgets: { update: async () => { widgetUpdates++; } },
      system: {
        snapshot: async () => initial,
        onSnapshot: (fn: (s: SystemSnapshot) => void) => { receive = fn; return () => {}; },
      },
      ...(modern ? {
        onMessage: (topic: string, fn: () => void) => {
          assert.equal(topic, "history.request"); request = fn; return () => {};
        },
        broadcast: async (topic: string, value: unknown) => {
          assert.equal(topic, "history"); broadcasts.push(value);
          if (rejectFirstChunk && (value as { index: number }).index === 0) throw new Error("tooLarge");
        },
        onDispose: (fn: () => void | Promise<void>) => { dispose = fn; return () => {}; },
      } : {}),
    };
    await activate(ctx);
    assert.ok(receive, "后台保持订阅");
    assert.equal(widgetUpdates, 4, "初始快照继续更新四款组件");
    if (modern) {
      receive!({ ...initial, timestampMs: initial.timestampMs + 1500 });
      request!();
      const expected = [toHistoryPoint(initial), toHistoryPoint(initial),
        toHistoryPoint({ ...initial, timestampMs: initial.timestampMs + 1500 })];
      assert.deepEqual(broadcasts, [{ seq: 1, index: 0, total: 1, points: expected }]);
      await dispose!();
      assert.deepEqual(writes, [["history", expected]]);
      for (let i = 0; i < 450; i++) {
        receive!({ ...initial, timestampMs: initial.timestampMs + 3000 + i });
      }
      rejectFirstChunk = true;
      request!();
      await new Promise<void>((resolve) => setImmediate(resolve));
      const segments = broadcasts.slice(1) as Array<{ seq: number; index: number; total: number; points: unknown[] }>;
      assert.equal(segments.length, 4, "一个失败的段不能阻止其余段发送");
      for (const [index, segment] of segments.entries()) {
        assert.equal(segment.seq, 2);
        assert.equal(segment.index, index);
        assert.equal(segment.total, 4);
        assert.equal(segment.points.length, 100);
        assert.ok(Buffer.byteLength(JSON.stringify(segment)) < 64 * 1024);
      }
      assert.deepEqual(segments.flatMap((s) => s.points), Array.from({ length: 400 }, (_, i) =>
        toHistoryPoint({ ...initial, timestampMs: initial.timestampMs + 3050 + i })));
      clear!();
      request!();
      assert.deepEqual(broadcasts.at(-1), { seq: 3, index: 0, total: 1, points: [] });
    } else {
      assert.equal(request, undefined);
      assert.equal(dispose, undefined);
      assert.deepEqual(writes, []);
    }
  });
}
