import assert from "node:assert/strict";
import { test } from "node:test";
import { readSystemSnapshot, type SystemSnapshot } from "./snapshot.ts";

const sample: SystemSnapshot = {
  timestampMs: 1_700_000_000_000,
  uptimeSeconds: 12345,
  chip: "Apple M4 Pro",
  loadAvg: [2.5, 3.1, 2.8],
  totalPowerW: 18.4,
  cpu: {
    totalPct: 34.2,
    userPct: 24.1,
    systemPct: 10.1,
    idlePct: 65.8,
    eCorePct: 58,
    pCorePct: 22,
    eCoreCount: 4,
    pCoreCount: 8,
    cores: [
      { id: 0, kind: "e", pct: 60 },
      { id: 4, kind: "p", pct: 20 },
    ],
    freqGhz: 3.35,
    tempC: 68.5,
    powerW: 9.2,
  },
  memory: {
    totalBytes: 68_719_476_736,
    usedBytes: 42_000_000_000,
    appBytes: 30_000_000_000,
    wiredBytes: 5_000_000_000,
    compressedBytes: 7_000_000_000,
    freeBytes: 26_719_476_736,
    swapUsedBytes: 0,
    swapTotalBytes: 0,
    pressurePct: 17,
    pressureLevel: "normal",
  },
  gpu: {
    available: true,
    usagePct: 21,
    memoryUsedBytes: 1_500_000_000,
    memoryPct: 2.2,
    tempC: 65,
    freqGhz: 0.45,
    powerW: 3.1,
  },
  disk: {
    readBps: 9000,
    writeBps: 851000,
    volumes: [
      {
        name: "Macintosh HD",
        mount: "/System/Volumes/Data",
        totalBytes: 500_000_000_000,
        usedBytes: 380_000_000_000,
        freeBytes: 120_000_000_000,
        usedPct: 76,
      },
    ],
  },
  network: {
    rxBps: 233_000,
    txBps: 92_000,
    interfaceName: "en0",
    localIp: "192.168.2.16",
    rxTotalBytes: 1_000_000_000,
    txTotalBytes: 400_000_000,
  },
  battery: {
    present: true,
    percent: 88,
    charging: false,
    pluggedIn: true,
    healthPct: 97,
    cycleCount: 42,
  },
  top: {
    cpu: [{ pid: 100, name: "node", value: 45.2 }],
    memory: [{ pid: 200, name: "Chrome", value: 2_000_000_000 }],
    network: [
      { pid: 300, name: "mDNSResponder", value: 5000, secondary: 100_000 },
    ],
    disk: [{ pid: 400, name: "WindowServer", value: 1200 }],
    power: [{ pid: 100, name: "node", value: 83.4 }],
  },
};

test("readSystemSnapshot：合法快照原样通过，非法范围或缺失字段拒绝", () => {
  assert.deepEqual(readSystemSnapshot(sample), sample);
  assert.equal(readSystemSnapshot(null), undefined);
  assert.equal(
    readSystemSnapshot({ ...sample, cpu: { ...sample.cpu, totalPct: 150 } }),
    undefined,
  );
  assert.equal(
    readSystemSnapshot({
      ...sample,
      memory: { ...sample.memory, pressureLevel: "extreme" },
    }),
    undefined,
  );
  assert.equal(
    readSystemSnapshot({
      ...sample,
      top: { ...sample.top, cpu: [{ pid: -1, name: "bad", value: 1 }] },
    }),
    undefined,
  );
});
