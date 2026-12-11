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

function backendFixture(history: unknown[] = []) {
  let receive: ((s: SystemSnapshot) => void) | undefined;
  const methods = new Map<string, (params: unknown) => unknown>();
  const messages = new Map<string, (data: unknown) => void>();
  const broadcasts: Array<[string, unknown]> = [];
  const writes: unknown[] = [];
  let clear = () => {};
  let present = (_presence: { open: number; visible: number }) => {};
  let dispose: () => void | Promise<void> = () => {};
  let widgetUpdates = 0;
  let stopped = 0;
  let collected = 0;
  let latest: SystemSnapshot | undefined;
  const initial = { ...snap, timestampMs: Date.now() };
  let rejectFirstChunk = false;

  const emit = (next: SystemSnapshot) => {
    latest = next;
    receive?.(next);
  };
  return {
    initial, broadcasts, writes, emit,
    request: () => messages.get("history.request")?.(null),
    snapshot: () => methods.get("system.snapshot")?.(null),
    present: (visible: number) => present({ open: 1, visible }),
    dispose: () => dispose(),
    clear: () => clear(),
    rejectFirst: () => { rejectFirstChunk = true; },
    get widgetUpdates() { return widgetUpdates; },
    get stopped() { return stopped; },
    get collected() { return collected; },
    sampler: {
      async snapshot() {
        if (!latest) { collected++; emit(initial); }
        return latest!;
      },
      subscribe(fn: (s: SystemSnapshot) => void) {
        receive = fn;
        return () => { receive = undefined; };
      },
      stop() { stopped++; receive = undefined; },
    },
    ctx: {
      settings: { get: () => ({}), onChange: () => () => {} },
      cache: {
        read: async () => history,
        write: async (key: string, value: unknown) => { writes.push([key, value]); },
        onCleared: (fn: () => void) => { clear = fn; return () => {}; },
      },
      widgets: { update: async () => { widgetUpdates++; } },
      tools: { register: async () => {} },
      handle(method: string, fn: (params: unknown) => unknown) {
        methods.set(method, fn);
        return () => { methods.delete(method); };
      },
      onMessage(topic: string, fn: (data: unknown) => void) {
        messages.set(topic, fn);
        return () => { messages.delete(topic); };
      },
      async broadcast(topic: string, value: unknown) {
        broadcasts.push([topic, value]);
        if (rejectFirstChunk && (value as { index: number }).index === 0) throw new Error("tooLarge");
      },
      onPresence(fn: typeof present) { present = fn; return () => {}; },
      onDispose(fn: typeof dispose) { dispose = fn; return () => {}; },
    },
  };
}

test("后台共享与收尾：历史分段、缓存、组件与采样器停用", async () => {
  const { activate } = await import("./main.ts");
  const f = backendFixture();
  await activate(f.ctx, f.sampler);
  f.emit(f.initial);
  assert.equal(f.widgetUpdates, 4);
  f.request();
  assert.deepEqual(f.broadcasts, [["history", { seq: 1, index: 0, total: 1, points: [toHistoryPoint(f.initial)] }]]);

  for (let i = 1; i <= 450; i++) {
    f.emit({ ...f.initial, timestampMs: f.initial.timestampMs + i });
  }
  f.rejectFirst();
  f.request();
  const segments = f.broadcasts.slice(1).map(([, segment]) => segment) as
    Array<{ seq: number; index: number; total: number; points: unknown[] }>;
  assert.equal(segments.length, 4, "一个失败的段不能阻止其余段发送");
  for (const [index, segment] of segments.entries()) {
    assert.equal(segment.seq, 2);
    assert.equal(segment.index, index);
    assert.equal(segment.total, 4);
    assert.equal(segment.points.length, 100);
    assert.ok(Buffer.byteLength(JSON.stringify(segment)) < 64 * 1024);
  }
  const expected = Array.from({ length: 400 }, (_, i) =>
    toHistoryPoint({ ...f.initial, timestampMs: f.initial.timestampMs + 51 + i }));
  assert.deepEqual(segments.flatMap((s) => s.points), expected);
  await f.dispose();
  assert.equal(f.stopped, 1);
  assert.deepEqual(f.writes, [["history", expected]]);
});

test("后台清空历史后仍发空段", async () => {
  const { activate } = await import("./main.ts");
  const f = backendFixture([toHistoryPoint({ ...snap, timestampMs: Date.now() })]);
  await activate(f.ctx, f.sampler);
  f.clear();
  f.request();
  assert.deepEqual(f.broadcasts, [["history", { seq: 1, index: 0, total: 1, points: [] }]]);
  await f.dispose();
});

test("后台快照按页面可见性广播", async () => {
  const { activate } = await import("./main.ts");
  const f = backendFixture();
  await activate(f.ctx, f.sampler);
  f.emit(f.initial);
  f.present(0);
  f.emit(f.initial);
  assert.deepEqual(f.broadcasts, []);
  f.present(2);
  const visible = { ...f.initial, timestampMs: f.initial.timestampMs + 1500 };
  f.emit(visible);
  f.present(0);
  f.emit(f.initial);
  assert.deepEqual(f.broadcasts, [["system.snapshot", visible]]);
  await f.dispose();
});

test("后台 system.snapshot 首次采样并返回最新快照", async () => {
  const { activate } = await import("./main.ts");
  const f = backendFixture();
  await activate(f.ctx, f.sampler);
  assert.equal(await f.snapshot(), f.initial);
  assert.equal(f.collected, 1);
  const latest = { ...f.initial, timestampMs: f.initial.timestampMs + 1500 };
  f.emit(latest);
  assert.equal(await f.snapshot(), latest);
  assert.equal(f.collected, 1);
  await f.dispose();
  assert.equal(f.snapshot(), undefined);
});
