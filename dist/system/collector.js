import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeCpuMetrics, parseBatteryMetrics, parseDfVolumes, parseDiskTotals, parseGpuMetrics, parseMacmonLine, parseMemoryMetrics, parseNetstatTotals, parseNettop, parsePsTop, parseTopPowerAndDisk } from "./parsers.js";
function runCmd(signal, cmd, args, timeoutMs = 2500) {
    return new Promise((resolve)=>{
        execFile(cmd, args, {
            signal,
            killSignal: "SIGKILL",
            timeout: timeoutMs,
            maxBuffer: 2 * 1024 * 1024
        }, (err, stdout)=>{
            if (err) resolve("");
            else resolve(stdout ?? "");
        });
    }).catch(()=>"");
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
function localIpOf(iface) {
    const list = os.networkInterfaces()[iface];
    return list?.find((a)=>a.family === "IPv4" && !a.internal)?.address;
}
export class MacSystemCollector {
    chip = os.cpus()[0]?.model?.trim() || "Apple Silicon";
    eCoreCount = 0;
    pCoreCount = os.cpus().length;
    totalMemBytes = os.totalmem();
    staticLoaded = false;
    prevCpus;
    prevDisk;
    prevNet;
    prevNettop = new Map();
    prevNettopAt = 0;
    volumes = [];
    battery = {
        present: false,
        percent: 100,
        charging: false,
        pluggedIn: true
    };
    top = {
        cpu: [],
        memory: [],
        network: [],
        disk: [],
        power: []
    };
    macmonSample;
    macmonProc;
    startMacmon() {
        if (this.macmonProc) return;
        const bin = findMacmon();
        if (!bin) return;
        try {
            const proc = spawn(path.resolve(bin), [
                "pipe",
                "-i",
                "2000"
            ], {
                stdio: [
                    "ignore",
                    "pipe",
                    "ignore"
                ]
            });
            this.macmonProc = proc;
            let buf = "";
            proc.stdout?.on("data", (chunk)=>{
                if (this.macmonProc !== proc) return;
                buf += chunk.toString("utf8");
                const lines = buf.split("\n");
                buf = lines.pop() ?? "";
                for (const line of lines){
                    const sample = parseMacmonLine(line);
                    if (sample) this.macmonSample = sample;
                }
            });
            proc.on("exit", ()=>{
                if (this.macmonProc === proc) {
                    this.macmonProc = undefined;
                    this.macmonSample = undefined;
                }
            });
            proc.on("error", ()=>{
                if (this.macmonProc === proc) {
                    this.macmonProc = undefined;
                    this.macmonSample = undefined;
                }
            });
        } catch  {
            this.macmonProc = undefined;
        }
    }
    stopMacmon() {
        this.macmonSample = undefined;
        if (!this.macmonProc) return;
        try {
            this.macmonProc.kill("SIGKILL");
        } catch  {}
        this.macmonProc = undefined;
    }
    async ensureStaticInfo(signal) {
        if (this.staticLoaded) return;
        const out = await runCmd(signal, "/usr/sbin/sysctl", [
            "-n",
            "machdep.cpu.brand_string",
            "hw.perflevel0.physicalcpu",
            "hw.perflevel1.physicalcpu",
            "hw.memsize"
        ]);
        signal.throwIfAborted();
        this.staticLoaded = true;
        const lines = out.split("\n").map((s)=>s.trim()).filter(Boolean);
        if (lines[0]) this.chip = lines[0];
        const p = Number(lines[1]);
        const e = Number(lines[2]);
        const mem = Number(lines[3]);
        if (Number.isInteger(p) && Number.isInteger(e) && p + e > 0) {
            this.pCoreCount = p;
            this.eCoreCount = e;
        }
        if (Number.isFinite(mem) && mem > 0) this.totalMemBytes = mem;
    }
    powerTopRunning = false;
    lastPowerTopAt = 0;
    async collectSlow(signal) {
        await this.ensureStaticInfo(signal);
        signal.throwIfAborted();
        const now = Date.now();
        const [dfOut, pmsetOut, battIoreg, psOut, nettopOut] = await Promise.all([
            runCmd(signal, "/bin/df", [
                "-k",
                "-P"
            ]),
            runCmd(signal, "/usr/bin/pmset", [
                "-g",
                "batt"
            ]),
            runCmd(signal, "/usr/sbin/ioreg", [
                "-r",
                "-n",
                "AppleSmartBattery",
                "-d",
                "1"
            ]),
            runCmd(signal, "/bin/ps", [
                "-Ao",
                "pid=,pcpu=,rss=,comm="
            ]),
            runCmd(signal, "/usr/bin/nettop", [
                "-P",
                "-L",
                "1",
                "-J",
                "bytes_in,bytes_out",
                "-x",
                "-n"
            ], 2000)
        ]);
        signal.throwIfAborted();
        const vols = parseDfVolumes(dfOut);
        if (vols.length > 0) this.volumes = vols;
        if (pmsetOut) this.battery = parseBatteryMetrics(pmsetOut, battIoreg);
        const coreCount = Math.max(1, this.eCoreCount + this.pCoreCount || os.cpus().length);
        const psTop = parsePsTop(psOut, 8, coreCount);
        const elapsedSec = this.prevNettopAt > 0 ? Math.max(0.5, (now - this.prevNettopAt) / 1000) : 0;
        const netParsed = parseNettop(nettopOut, this.prevNettop, elapsedSec, 8);
        this.prevNettop = netParsed.totals;
        this.prevNettopAt = now;
        this.top = {
            ...this.top,
            cpu: psTop.cpu,
            memory: psTop.memory,
            network: netParsed.top
        };
        if (!this.powerTopRunning && now - this.lastPowerTopAt >= 8_000) {
            this.powerTopRunning = true;
            this.lastPowerTopAt = now;
            void runCmd(signal, "/usr/bin/top", [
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
            ], 4500).then((topOut)=>{
                if (signal.aborted) return;
                const topPD = parseTopPowerAndDisk(topOut, 8);
                this.top = {
                    ...this.top,
                    disk: topPD.disk,
                    power: topPD.power
                };
            }).finally(()=>{
                this.powerTopRunning = false;
            });
        }
    }
    async collectFast(signal) {
        await this.ensureStaticInfo(signal);
        signal.throwIfAborted();
        const now = Date.now();
        const curCpus = os.cpus().map((c)=>({
                ...c.times
            }));
        const cpu = computeCpuMetrics(this.prevCpus, curCpus, this.eCoreCount, this.pCoreCount);
        this.prevCpus = curCpus;
        const [vmOut, pressureOut, swapOut, gpuOut, diskOut, netOut, routeOut] = await Promise.all([
            runCmd(signal, "/usr/bin/vm_stat", []),
            runCmd(signal, "/usr/bin/memory_pressure", [
                "-Q"
            ]),
            runCmd(signal, "/usr/sbin/sysctl", [
                "-n",
                "vm.swapusage"
            ]),
            runCmd(signal, "/usr/sbin/ioreg", [
                "-r",
                "-c",
                "IOAccelerator",
                "-d",
                "2"
            ]),
            runCmd(signal, "/usr/sbin/ioreg", [
                "-r",
                "-c",
                "IOBlockStorageDriver",
                "-d",
                "2"
            ]),
            runCmd(signal, "/usr/sbin/netstat", [
                "-ibn"
            ]),
            runCmd(signal, "/sbin/route", [
                "-n",
                "get",
                "default"
            ])
        ]);
        signal.throwIfAborted();
        const memory = parseMemoryMetrics(vmOut, pressureOut, this.totalMemBytes, swapOut);
        const gpu = parseGpuMetrics(gpuOut, this.totalMemBytes);
        const diskTotals = parseDiskTotals(diskOut);
        let readBps = 0;
        let writeBps = 0;
        if (this.prevDisk && now > this.prevDisk.at) {
            const sec = (now - this.prevDisk.at) / 1000;
            readBps = Math.max(0, Math.round((diskTotals.readBytes - this.prevDisk.readBytes) / sec));
            writeBps = Math.max(0, Math.round((diskTotals.writeBytes - this.prevDisk.writeBytes) / sec));
        }
        this.prevDisk = {
            ...diskTotals,
            at: now
        };
        const iface = /interface:\s*(\S+)/.exec(routeOut)?.[1] ?? "en0";
        const netTotals = parseNetstatTotals(netOut, iface);
        let rxBps = 0;
        let txBps = 0;
        if (this.prevNet && this.prevNet.iface === iface && now > this.prevNet.at) {
            const sec = (now - this.prevNet.at) / 1000;
            rxBps = Math.max(0, Math.round((netTotals.rxBytes - this.prevNet.rxBytes) / sec));
            txBps = Math.max(0, Math.round((netTotals.txBytes - this.prevNet.txBytes) / sec));
        }
        this.prevNet = {
            ...netTotals,
            at: now,
            iface
        };
        const mm = this.macmonSample;
        const loads = os.loadavg();
        return {
            timestampMs: now,
            uptimeSeconds: Math.floor(os.uptime()),
            chip: this.chip,
            loadAvg: [
                Math.round((loads[0] ?? 0) * 100) / 100,
                Math.round((loads[1] ?? 0) * 100) / 100,
                Math.round((loads[2] ?? 0) * 100) / 100
            ],
            ...mm?.totalPowerW !== undefined ? {
                totalPowerW: mm.totalPowerW
            } : {},
            cpu: {
                ...cpu,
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
            memory,
            gpu: {
                ...gpu,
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
                readBps,
                writeBps,
                volumes: this.volumes
            },
            network: {
                rxBps,
                txBps,
                interfaceName: iface,
                ...localIpOf(iface) ? {
                    localIp: localIpOf(iface)
                } : {},
                rxTotalBytes: netTotals.rxBytes,
                txTotalBytes: netTotals.txBytes
            },
            battery: this.battery,
            top: this.top
        };
    }
}
