import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeCpuMetrics, parseBatteryMetrics, parseDfVolumes, parseDiskTotals, parseGpuMetrics, parseMacmonLine, parseMemoryMetrics, parseNetstatTotals, parseNettop, parsePsTop, parseTopPowerAndDisk } from "./parsers.js";
export function execWith(signal) {
    return (cmd, args, timeoutMs = 2500)=>new Promise((resolve)=>{
            try {
                execFile(cmd, args, {
                    ...signal ? {
                        signal
                    } : {},
                    killSignal: "SIGKILL",
                    timeout: timeoutMs,
                    maxBuffer: 2 * 1024 * 1024
                }, (err, stdout)=>resolve(err ? "" : stdout ?? ""));
            } catch  {
                resolve("");
            }
        });
}
export function findMacmon(env = process.env, home = os.homedir(), isExecutable = (file)=>{
    try {
        fs.accessSync(file, fs.constants.X_OK);
        return fs.statSync(file).isFile();
    } catch  {
        return false;
    }
}) {
    const candidates = [
        env.DESKMATE_MACMON,
        path.join(home, ".deskmate/bin/macmon"),
        path.join(home, ".deskmate-dev/bin/macmon"),
        "/opt/homebrew/bin/macmon",
        "/usr/local/bin/macmon",
        ...(env.PATH ?? "").split(path.delimiter).filter(Boolean).map((dir)=>path.resolve(dir, "macmon"))
    ];
    return candidates.find((file)=>file && isExecutable(file));
}
export async function readStatic(exec) {
    const out = await exec("/usr/sbin/sysctl", [
        "-n",
        "machdep.cpu.brand_string",
        "hw.perflevel0.physicalcpu",
        "hw.perflevel1.physicalcpu",
        "hw.memsize"
    ]);
    const lines = out.split("\n").map((s)=>s.trim()).filter(Boolean);
    const info = {
        chip: lines[0] || os.cpus()[0]?.model?.trim() || "Apple Silicon",
        eCores: 0,
        pCores: os.cpus().length,
        memBytes: os.totalmem()
    };
    const p = Number(lines[1]);
    const e = Number(lines[2]);
    const mem = Number(lines[3]);
    if (Number.isInteger(p) && Number.isInteger(e) && p + e > 0) {
        info.pCores = p;
        info.eCores = e;
    }
    if (Number.isFinite(mem) && mem > 0) info.memBytes = mem;
    return info;
}
export function usablePrev(prev, now, cpuCount, bootAt) {
    if (!prev || prev.at >= now || prev.at < bootAt) return undefined;
    return prev.cpus.length === cpuCount ? prev : undefined;
}
const perSec = (cur, old, sec)=>Math.max(0, Math.round((cur - old) / sec));
export async function measureFast(exec, info, prevRaw, now, cpus = os.cpus().map((c)=>({
        ...c.times
    }))) {
    const bootAt = now - os.uptime() * 1000 - 5_000;
    const prev = usablePrev(prevRaw, now, cpus.length, bootAt);
    const cpu = computeCpuMetrics(prev?.cpus, cpus, info.eCores, info.pCores);
    const [vmOut, pressureOut, swapOut, gpuOut, diskOut, netOut, routeOut] = await Promise.all([
        exec("/usr/bin/vm_stat", []),
        exec("/usr/bin/memory_pressure", [
            "-Q"
        ]),
        exec("/usr/sbin/sysctl", [
            "-n",
            "vm.swapusage"
        ]),
        exec("/usr/sbin/ioreg", [
            "-r",
            "-c",
            "IOAccelerator",
            "-d",
            "2"
        ]),
        exec("/usr/sbin/ioreg", [
            "-r",
            "-c",
            "IOBlockStorageDriver",
            "-d",
            "2"
        ]),
        exec("/usr/sbin/netstat", [
            "-ibn"
        ]),
        exec("/sbin/route", [
            "-n",
            "get",
            "default"
        ])
    ]);
    const memory = parseMemoryMetrics(vmOut, pressureOut, info.memBytes, swapOut);
    const gpu = parseGpuMetrics(gpuOut, info.memBytes);
    const disk = parseDiskTotals(diskOut);
    const iface = /interface:\s*(\S+)/.exec(routeOut)?.[1] ?? "en0";
    const net = parseNetstatTotals(netOut, iface);
    const sec = prev ? (now - prev.at) / 1000 : 0;
    const netPrev = prev && prev.net.iface === iface ? prev.net : undefined;
    const loads = os.loadavg();
    const r2 = (n)=>Math.round((n ?? 0) * 100) / 100;
    const localIp = os.networkInterfaces()[iface]?.find((a)=>a.family === "IPv4" && !a.internal)?.address;
    return {
        fast: {
            at: now,
            uptimeSeconds: Math.floor(os.uptime()),
            loadAvg: [
                r2(loads[0]),
                r2(loads[1]),
                r2(loads[2])
            ],
            cpu,
            memory,
            gpu,
            readBps: prev ? perSec(disk.readBytes, prev.disk.readBytes, sec) : 0,
            writeBps: prev ? perSec(disk.writeBytes, prev.disk.writeBytes, sec) : 0,
            rxBps: netPrev ? perSec(net.rxBytes, netPrev.rxBytes, sec) : 0,
            txBps: netPrev ? perSec(net.txBytes, netPrev.txBytes, sec) : 0,
            iface,
            ...localIp ? {
                localIp
            } : {},
            rxTotalBytes: net.rxBytes,
            txTotalBytes: net.txBytes
        },
        readings: {
            at: now,
            cpus,
            disk,
            net: {
                ...net,
                iface
            }
        }
    };
}
export async function measureSlow(exec, info, prevNettop, now) {
    const [dfOut, pmsetOut, battIoreg, psOut, nettopOut] = await Promise.all([
        exec("/bin/df", [
            "-k",
            "-P"
        ]),
        exec("/usr/bin/pmset", [
            "-g",
            "batt"
        ]),
        exec("/usr/sbin/ioreg", [
            "-r",
            "-n",
            "AppleSmartBattery",
            "-d",
            "1"
        ]),
        exec("/bin/ps", [
            "-Ao",
            "pid=,pcpu=,rss=,comm="
        ]),
        exec("/usr/bin/nettop", [
            "-P",
            "-L",
            "1",
            "-J",
            "bytes_in,bytes_out",
            "-x",
            "-n"
        ], 2000)
    ]);
    const cores = Math.max(1, info.eCores + info.pCores || os.cpus().length);
    const ps = parsePsTop(psOut, 8, cores);
    const prev = prevNettop && prevNettop.at < now ? prevNettop : undefined;
    const prevMap = new Map(Object.entries(prev?.totals ?? {}).map(([k, [inB, outB]])=>[
            k,
            {
                inB,
                outB
            }
        ]));
    const elapsed = prev ? Math.max(0.5, (now - prev.at) / 1000) : 0;
    const net = parseNettop(nettopOut, prevMap, elapsed, 8);
    return {
        slow: {
            at: now,
            volumes: parseDfVolumes(dfOut),
            battery: pmsetOut ? parseBatteryMetrics(pmsetOut, battIoreg) : EMPTY_BATTERY,
            cpu: ps.cpu,
            memory: ps.memory,
            network: net.top
        },
        nettop: {
            at: now,
            totals: Object.fromEntries([
                ...net.totals
            ].map(([k, v])=>[
                    k,
                    [
                        v.inB,
                        v.outB
                    ]
                ]))
        }
    };
}
export async function measurePower(exec, now) {
    const out = await exec("/usr/bin/top", [
        "-l",
        "2",
        "-s",
        "1",
        "-n",
        "12",
        "-o",
        "power",
        "-stats",
        "pid,command,power,pageins"
    ], 4500);
    return {
        at: now(),
        ...parseTopPowerAndDisk(out, 8)
    };
}
export async function measureMacmon(exec, bin, now) {
    const out = await exec(path.resolve(bin), [
        "pipe",
        "-s",
        "1",
        "-i",
        "1000"
    ], 4000);
    let sample;
    for (const line of out.split("\n"))sample = parseMacmonLine(line) ?? sample;
    return sample ? {
        at: now(),
        sample
    } : undefined;
}
const EMPTY_BATTERY = {
    present: false,
    percent: 100,
    charging: false,
    pluggedIn: true
};
export function composeSnapshot(info, f, slow, power, macmon) {
    const mm = macmon?.sample;
    return {
        timestampMs: f.at,
        uptimeSeconds: f.uptimeSeconds,
        chip: info.chip,
        loadAvg: f.loadAvg,
        ...mm?.totalPowerW !== undefined ? {
            totalPowerW: mm.totalPowerW
        } : {},
        cpu: {
            ...f.cpu,
            ...mm?.cpuFreqGhz !== undefined ? {
                freqGhz: mm.cpuFreqGhz
            } : {},
            ...mm?.cpuTempC !== undefined ? {
                tempC: mm.cpuTempC
            } : {},
            ...mm?.cpuPowerW !== undefined ? {
                powerW: mm.cpuPowerW
            } : {}
        },
        memory: f.memory,
        gpu: {
            ...f.gpu,
            ...mm?.gpuTempC !== undefined ? {
                tempC: mm.gpuTempC
            } : {},
            ...mm?.gpuFreqGhz !== undefined ? {
                freqGhz: mm.gpuFreqGhz
            } : {},
            ...mm?.gpuPowerW !== undefined ? {
                powerW: mm.gpuPowerW
            } : {}
        },
        disk: {
            readBps: f.readBps,
            writeBps: f.writeBps,
            volumes: slow?.volumes ?? []
        },
        network: {
            rxBps: f.rxBps,
            txBps: f.txBps,
            interfaceName: f.iface,
            ...f.localIp ? {
                localIp: f.localIp
            } : {},
            rxTotalBytes: f.rxTotalBytes,
            txTotalBytes: f.txTotalBytes
        },
        battery: slow?.battery ?? EMPTY_BATTERY,
        top: {
            cpu: slow?.cpu ?? [],
            memory: slow?.memory ?? [],
            network: slow?.network ?? [],
            disk: power?.disk ?? [],
            power: power?.power ?? []
        }
    };
}
