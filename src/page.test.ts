import assert from "node:assert/strict";
import { test } from "node:test";
import { createHistoryAssembler, isSharedHistory } from "../ui/history.ts";
import { watchPage } from "../ui/live.ts";
import type { Snapshot } from "../ui/shared.ts";

const point = { t: 1, cpuUser: 2, cpuSys: 3, memPress: 4, memUsed: 5,
  gpu: 6, diskR: 7, diskW: 8, netRx: 9, netTx: 10 };
const chunk = (seq = 1, index = 0, total = 1, points = [point]) => ({ seq, index, total, points });
const snap: Snapshot = {
  timestampMs: 1, uptimeSeconds: 100, chip: "Apple M4", loadAvg: [1, 1, 1],
  cpu: { totalPct: 20, userPct: 15, systemPct: 5, idlePct: 80, eCorePct: 0,
    pCorePct: 20, eCoreCount: 0, pCoreCount: 4, cores: [] },
  memory: { totalBytes: 100, usedBytes: 50, appBytes: 30, wiredBytes: 10,
    compressedBytes: 10, freeBytes: 50, swapUsedBytes: 0, swapTotalBytes: 0,
    pressurePct: 20, pressureLevel: "normal" },
  gpu: { available: false },
  disk: { readBps: 0, writeBps: 0, volumes: [] },
  network: { rxBps: 0, txBps: 0, interfaceName: "en0", rxTotalBytes: 0, txTotalBytes: 0 },
  battery: { present: false, percent: 100, charging: false, pluggedIn: true },
  top: { cpu: [], memory: [], network: [], disk: [], power: [] },
};
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function fixture(initiallyVisible = true) {
  let visible = initiallyVisible;
  let visibility: ((next: boolean) => void) | undefined;
  let resolve: ((raw: unknown) => void) | undefined;
  const listeners = new Map<string, (raw: unknown) => void>();
  const calls: string[] = [];
  const ctx: Parameters<typeof watchPage>[0] = {
    cache: { read: async () => { calls.push("cache"); return [point]; } },
    call<T>(method: string) {
      assert.equal(method, "system.snapshot");
      calls.push("call");
      return new Promise<T>((done) => { resolve = (raw) => done(raw as T); });
    },
    onMessage(topic, fn) {
      calls.push(topic);
      listeners.set(topic, fn);
      return () => { calls.push(`off:${topic}`); listeners.delete(topic); };
    },
    broadcast: async (topic) => { calls.push(topic); },
    ui: {
      visible: () => visible,
      frame: () => undefined,
      onFrame: () => () => {},
      onVisibility(fn) { visibility = fn; return () => { visibility = undefined; }; },
    },
  };
  return {
    ctx, calls,
    setVisible(next: boolean) { visible = next; visibility?.(next); },
    emit: (raw: unknown = snap) => listeners.get("system.snapshot")?.(raw),
    history: (raw: unknown) => listeners.get("history")?.(raw),
    pending: () => resolve!,
  };
}

test("共享历史验证：分段形状与历史点校验", () => {
  assert.equal(isSharedHistory(chunk(1, 0, 1, [])), true);
  assert.equal(isSharedHistory(chunk()), true);
  for (const raw of [null, {}, "history", [], [point],
    { ...chunk(), seq: 0 }, { ...chunk(), seq: 1.5 }, { ...chunk(), seq: Infinity },
    { ...chunk(), index: -1 }, { ...chunk(), index: 1 }, { ...chunk(), index: 0.5 },
    { ...chunk(), total: 0 }, { ...chunk(), total: 5 }, { ...chunk(), total: 1.5 },
    { ...chunk(), points: null }, { ...chunk(), points: [null] },
    { ...chunk(), points: [point, {}] }, { ...chunk(), points: Array(101).fill(point) }]) {
    assert.equal(isSharedHistory(raw), false);
  }
  for (const key of Object.keys(point)) {
    for (const value of [undefined, "1", NaN, Infinity, -1]) {
      assert.equal(isSharedHistory({ ...chunk(), points: [{ ...point, [key]: value }] }), false);
    }
  }
});

test("分段拼装：乱序丢段不交、齐了交一次、新 seq 覆盖旧残段", () => {
  const assemble = createHistoryAssembler();
  const second = { ...point, t: 2 };
  assert.equal(assemble(chunk(1, 1, 3)), undefined); // 第 0 段之前的段不缓存
  assert.equal(assemble(chunk(1, 0, 3)), undefined);
  assert.equal(assemble(chunk(1, 2, 3, [second])), undefined);
  assert.equal(assemble(chunk(1, 2, 3, [second])), undefined); // 重复不算齐
  assert.equal(assemble(chunk(1, 1, 2)), undefined); // total 不一致
  assert.deepEqual(assemble(chunk(1, 1, 3)), [point, point, second]);
  assert.equal(assemble(chunk(1, 0, 3)), undefined); // 完成后重复也不再交
  assert.equal(assemble(chunk(1, 1, 3)), undefined);
  assert.equal(assemble(chunk(2, 0, 2)), undefined);
  assert.equal(assemble(chunk(3, 0, 2, [second])), undefined);
  assert.equal(assemble(chunk(2, 1, 2)), undefined);
  assert.equal(assemble(chunk(2, 0, 2)), undefined); // 旧 seq 不能抢回缓冲
  assert.deepEqual(assemble(chunk(3, 1, 2)), [second, point]);
  assert.deepEqual(assemble(chunk(4, 0, 1, [])), []);
});

test("历史超时：三秒未拼齐回退缓存，完成或退出取消回退", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  const histories: unknown[] = [];
  const stop = watchPage(f.ctx, () => {}, () => {}, (h) => histories.push(h));
  f.history(chunk(1, 0, 2));
  t.mock.timers.tick(2999);
  await tick();
  assert.deepEqual(histories, []);
  assert.equal(f.calls.includes("cache"), false);
  t.mock.timers.tick(1);
  await tick();
  assert.deepEqual(histories, [[point]]);
  assert.equal(f.calls.filter((v) => v === "cache").length, 1);
  f.setVisible(false);
  f.setVisible(true);
  f.history(chunk(2, 0, 2));
  f.history(chunk(2, 1, 2));
  assert.deepEqual(histories.at(-1), [point, point]);
  t.mock.timers.tick(3000);
  await tick();
  assert.equal(f.calls.filter((v) => v === "cache").length, 1);
  f.setVisible(false);
  f.setVisible(true);
  stop();
  t.mock.timers.tick(3000);
  await tick();
  assert.equal(f.calls.filter((v) => v === "cache").length, 1);
});

test("页面生命周期：2.0 可见时接快照，隐藏和退出后停止", async () => {
  const f = fixture();
  const frames: Snapshot[] = [];
  const histories: unknown[] = [];
  const visibility: boolean[] = [];
  const stop = watchPage(f.ctx, (s) => frames.push(s), (v) => visibility.push(v),
    (h) => histories.push(h));
  assert.deepEqual(visibility, [true]);
  assert.deepEqual(f.calls, ["history", "history.request", "system.snapshot", "call"]);
  f.history(chunk());
  f.history({ ...chunk(), points: [{}] });
  assert.deepEqual(histories, [[point]]);
  f.history(chunk(2, 0, 1, []));
  assert.deepEqual(histories.at(-1), []);

  const stale = f.pending();
  f.setVisible(false);
  assert.equal(f.calls.at(-1), "off:system.snapshot");
  f.emit();
  f.setVisible(true);
  f.setVisible(true);
  assert.deepEqual(visibility, [true, false, true]);
  assert.equal(f.calls.filter((v) => v === "call").length, 2);
  assert.equal(f.calls.filter((v) => v === "history.request").length, 2);
  stale(snap);
  await tick();
  assert.deepEqual(frames, []);
  f.pending()(snap);
  await tick();
  assert.deepEqual(frames, [snap]);

  stop();
  f.setVisible(false);
  f.emit();
  assert.deepEqual(frames, [snap]);
  assert.equal(f.calls.filter((v) => v === "off:system.snapshot").length, 2);
  assert.ok(f.calls.includes("off:history"));

  const hidden = fixture(false);
  const end = watchPage(hidden.ctx, () => {}, () => {});
  assert.deepEqual(hidden.calls, []);
  hidden.setVisible(true);
  assert.deepEqual(hidden.calls, ["system.snapshot", "call"]);
  end();
});

test("页面快照校验且推送先到时忽略补帧", async () => {
  const f = fixture();
  const frames: Snapshot[] = [];
  const stop = watchPage(f.ctx, (s) => frames.push(s), () => {});
  f.emit({ timestampMs: 3 });
  assert.deepEqual(frames, []);
  const pushed = { ...snap, timestampMs: 2 };
  f.emit(pushed);
  f.pending()(snap);
  await tick();
  assert.deepEqual(frames, [pushed]);
  stop();
});
