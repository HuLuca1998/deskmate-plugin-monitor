import assert from "node:assert/strict";
import { test } from "node:test";
import { createHistoryAssembler, isSharedHistory } from "../ui/history.ts";
import { watchPage } from "../ui/live.ts";
import type { PageContext } from "../ui/context.ts";
import type { Snapshot } from "../ui/shared.ts";

const point = { t: 1, cpuUser: 2, cpuSys: 3, memPress: 4, memUsed: 5,
  gpu: 6, diskR: 7, diskW: 8, netRx: 9, netTx: 10 };
const chunk = (seq = 1, index = 0, total = 1, points = [point]) => ({ seq, index, total, points });
const snap = { timestampMs: 1 } as Snapshot;
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function fixture(modern: boolean) {
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  let visible = true;
  let visibility: ((next: boolean) => void) | undefined;
  let listener: ((s: Snapshot) => void) | undefined;
  let resolve: ((s: Snapshot) => void) | undefined;
  let historyListener: ((raw: unknown) => void) | undefined;
  const calls: string[] = [];
  const ctx: PageContext = {
    settings: { get: () => ({}), onChange: () => () => {} },
    cache: { read: async () => { calls.push("cache"); return [point]; }, onCleared: () => () => {} },
    desktop: { open: async () => {} },
    system: {
      onSnapshot(fn) { calls.push("subscribe"); listener = fn; return () => { calls.push("unsubscribe"); listener = undefined; }; },
      snapshot() { calls.push("snapshot"); return new Promise((done) => { resolve = done; }); },
    },
  };
  if (modern) {
    ctx.ui = {
      visible: () => visible,
      onVisibility(fn) { visibility = fn; return () => { calls.push("offVisibility"); visibility = undefined; }; },
    };
    ctx.onMessage = (topic, fn) => {
      calls.push(topic); historyListener = fn;
      return () => { calls.push("offHistory"); historyListener = undefined; };
    };
    ctx.broadcast = async (topic) => { calls.push(topic); };
  }
  return { ctx, doc, calls,
    setVisible(next: boolean) {
      visible = next;
      doc.visibilityState = next ? "visible" : "hidden";
      if (modern) visibility?.(next);
      else doc.dispatchEvent(new Event("visibilitychange"));
    },
    emit: () => listener?.(snap),
    history: (raw: unknown) => historyListener?.(raw),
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
  const f = fixture(true);
  const histories: unknown[] = [];
  const stop = watchPage(f.ctx, () => {}, () => {}, (h) => histories.push(h), f.doc);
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

for (const modern of [true, false]) {
  test(`页面生命周期：${modern ? "1.6" : "旧宿主"}`, async () => {
    const f = fixture(modern);
    const frames: Snapshot[] = [];
    const histories: unknown[] = [];
    const visibility: boolean[] = [];
    const stop = watchPage(f.ctx, (s) => frames.push(s), (v) => visibility.push(v),
      (h) => histories.push(h), f.doc);
    await tick();
    assert.deepEqual(visibility, [true]);
    assert.equal(f.calls.filter((v) => v === "subscribe").length, 1);
    assert.equal(f.calls.filter((v) => v === "snapshot").length, 1);
    if (modern) {
      assert.deepEqual(f.calls.slice(0, 2), ["history", "history.request"]);
      assert.equal(f.calls.includes("cache"), false);
      f.history(chunk());
      f.history({ ...chunk(), points: [{}] });
      assert.deepEqual(histories, [[point]]);
      f.history(chunk(2, 0, 1, []));
      assert.deepEqual(histories.at(-1), []);
    } else {
      assert.deepEqual(histories, [[point]]);
      assert.ok(f.calls.indexOf("cache") < f.calls.indexOf("subscribe"));
    }
    f.emit();
    assert.equal(frames.length, 1);
    const stale = f.pending();
    f.setVisible(false);
    assert.equal(f.calls.at(-1), "unsubscribe");
    f.emit();
    stale(snap);
    await tick();
    assert.equal(frames.length, 1);
    f.setVisible(true);
    f.setVisible(true);
    assert.equal(f.calls.filter((v) => v === "subscribe").length, 2);
    assert.equal(f.calls.filter((v) => v === "snapshot").length, 2);
    if (modern) assert.equal(f.calls.filter((v) => v === "history.request").length, 2);
    f.pending()(snap);
    await tick();
    assert.equal(frames.length, 2);
    stop();
    f.setVisible(false);
    f.emit();
    assert.equal(frames.length, 2);
    assert.equal(f.calls.filter((v) => v === "unsubscribe").length, 2);
    if (modern) assert.ok(f.calls.includes("offHistory") && f.calls.includes("offVisibility"));

    const hidden = fixture(modern);
    hidden.setVisible(false);
    const end = watchPage(hidden.ctx, () => {}, () => {}, () => {}, hidden.doc);
    assert.equal(hidden.calls.includes("subscribe"), false);
    assert.equal(hidden.calls.includes("snapshot"), false);
    hidden.setVisible(true);
    await tick();
    assert.equal(hidden.calls.filter((v) => v === "subscribe").length, 1);
    end();
  });
}
