import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeHistory, readHistory } from "../ui/history.ts";
import { PAGE_PERIOD_MS, watchPage } from "../ui/live.ts";
import type { Snapshot } from "../ui/shared.ts";

const point = { t: 1, cpuUser: 2, cpuSys: 3, memPress: 4, memUsed: 5,
  gpu: 6, diskR: 7, diskW: 8, netRx: 9, netTx: 10 };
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
const at = (timestampMs: number): Snapshot => ({ ...snap, timestampMs });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function fixture(initiallyVisible = true) {
  let visible = initiallyVisible;
  let visibility: ((next: boolean) => void) | undefined;
  const pending: Array<{ method: string; resolve: (raw: unknown) => void }> = [];
  const listeners = new Map<string, (raw: unknown) => void>();
  const calls: string[] = [];
  const ctx: Parameters<typeof watchPage>[0] = {
    call<T>(method: string) {
      calls.push(method);
      return new Promise<T>((done) => { pending.push({ method, resolve: (raw) => done(raw as T) }); });
    },
    onMessage(topic, fn) {
      listeners.set(topic, fn);
      return () => { calls.push(`off:${topic}`); listeners.delete(topic); };
    },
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
    push: (raw: unknown) => listeners.get("system.snapshot")?.(raw),
    /** 回最早一个还没答的某种调用 */
    answer(method: string, raw: unknown) {
      const i = pending.findIndex((p) => p.method === method);
      assert.ok(i >= 0, `没有在等的 ${method}`);
      pending.splice(i, 1)[0]!.resolve(raw);
    },
  };
}

test("历史：只收按时间排好的合法点；合并时接上页面之后收到的、不重复", () => {
  assert.deepEqual(readHistory([point, { ...point, t: 2 }]), [point, { ...point, t: 2 }]);
  for (const raw of [null, {}, [null], [{ ...point, cpuUser: -1 }], [{ ...point, gpu: "1" }],
    [{ ...point, t: 2 }, point], Array(401).fill(point)]) {
    assert.equal(readHistory(raw), undefined);
  }
  const base = [point, { ...point, t: 5 }];
  const local = [{ ...point, t: 4 }, { ...point, t: 5 }, { ...point, t: 6 }];
  assert.deepEqual(mergeHistory(base, local).map((p) => p.t), [1, 5, 6]);
  assert.deepEqual(mergeHistory([], local).map((p) => p.t), [4, 5, 6]);
  assert.equal(mergeHistory(Array(400).fill(point), [{ ...point, t: 9 }]).length, 400);
});

test("页面看得见时自己定时要快照；推来的也算、重新计时；藏起来就停", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  const frames: number[] = [];
  const histories: unknown[] = [];
  const visibility: boolean[] = [];
  const stop = watchPage(f.ctx, (s) => frames.push(s.timestampMs), (v) => visibility.push(v),
    (h) => histories.push(h));
  assert.deepEqual(visibility, [true]);
  assert.deepEqual(f.calls, ["history", "sample"]);
  f.answer("history", [point]);
  f.answer("sample", at(10));
  await tick();
  assert.deepEqual(histories, [[point]]);
  assert.deepEqual(frames, [10]);

  t.mock.timers.tick(PAGE_PERIOD_MS - 1);
  assert.equal(f.calls.filter((c) => c === "sample").length, 1);
  f.push(at(20));
  t.mock.timers.tick(PAGE_PERIOD_MS - 1);
  assert.equal(f.calls.filter((c) => c === "sample").length, 1, "推来的一份重新计时");
  t.mock.timers.tick(1);
  assert.equal(f.calls.filter((c) => c === "sample").length, 2);
  f.push(at(15));
  f.push(at(20));
  f.push({ timestampMs: 30 });
  assert.deepEqual(frames, [10, 20], "旧的、重复的、坏的都不要");

  f.setVisible(false);
  f.answer("sample", at(40));
  f.push(at(41));
  await tick();
  t.mock.timers.tick(PAGE_PERIOD_MS * 5);
  assert.deepEqual(frames, [10, 20]);
  assert.equal(f.calls.filter((c) => c === "sample").length, 2, "藏着不调");

  f.setVisible(true);
  assert.deepEqual(f.calls.slice(-2), ["history", "sample"], "重新露出来先要历史");
  f.answer("sample", at(50));
  await tick();
  assert.deepEqual(frames, [10, 20, 50]);

  stop();
  f.push(at(60));
  t.mock.timers.tick(PAGE_PERIOD_MS * 5);
  assert.deepEqual(frames, [10, 20, 50]);
  assert.equal(f.calls.filter((c) => c === "sample").length, 3);
  assert.ok(f.calls.includes("off:system.snapshot"));
});

test("命令出错、迟迟不答也接着按时要", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  const stop = watchPage(f.ctx, () => {}, () => {});
  assert.deepEqual(f.calls, ["sample"], "没要历史的页面不调 history");
  t.mock.timers.tick(PAGE_PERIOD_MS);
  t.mock.timers.tick(PAGE_PERIOD_MS);
  assert.equal(f.calls.filter((c) => c === "sample").length, 3);
  stop();
});

test("一开始藏着的页面不调；露出来才开始", () => {
  const f = fixture(false);
  const stop = watchPage(f.ctx, () => {}, () => {}, () => {});
  assert.deepEqual(f.calls, []);
  f.setVisible(true);
  assert.deepEqual(f.calls, ["history", "sample"]);
  stop();
});
