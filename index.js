const fs = require("fs");
const path = require("path");
const core = require("@actions/core");

// the whole disks (eg: sda, vda, nvme0n1 or mmcblk0), leaving out their
// partitions and the devices stacked on them (eg: dm-0 or md2), which
// would count the same write once more for each layer
const WHOLE_DISK = /^((s|v|h|xv)d[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;

const DEFAULT_BUDGET_GB = 200;

function readText(filePath) {
    try {
        return fs.readFileSync(filePath, "utf8");
    } catch (err) {
        return null;
    }
}

function readCgroup(cgroupPath = "/proc/self/cgroup") {
    // the path of the cgroup v2 of the process (its "0::" entry), absent
    // on the machines with only cgroup v1 and on the other platforms
    const text = readText(cgroupPath);
    if (text === null) return null;
    const entry = text.split("\n").find(line => line.startsWith("0::"));
    return entry ? entry.slice(3).trim() : null;
}

function readIoStat(ioStatPath) {
    // the largest bytes written among the devices of the cgroup, as the
    // stacked devices (eg: dm-0 on vda) each count the same write
    const text = readText(ioStatPath);
    if (text === null) return null;
    const written = text
        .split("\n")
        .map(line => /\bwbytes=(\d+)/.exec(line))
        .filter(match => match)
        .map(match => Number(match[1]));
    return written.length ? Math.max(...written) : 0;
}

function readDiskStats(diskStatsPath = "/proc/diskstats") {
    // the sectors written to the whole disks of the machine, in bytes
    const text = readText(diskStatsPath);
    if (text === null) return null;
    return text
        .split("\n")
        .map(line => line.trim().split(/\s+/))
        .filter(fields => fields.length > 9 && WHOLE_DISK.test(fields[2]))
        .reduce((total, fields) => total + Number(fields[9]) * 512, 0);
}

function readWritten(
    cgroupPath = "/proc/self/cgroup",
    cgroupRoot = "/sys/fs/cgroup",
    diskStatsPath = "/proc/diskstats"
) {
    // the writes of the cgroup of the job (eg: the container of a self-hosted
    // runner), falling back to the ones of the whole disks of the machine
    const cgroup = readCgroup(cgroupPath);
    if (cgroup !== null) {
        const bytes = readIoStat(path.join(cgroupRoot, cgroup, "io.stat"));
        if (bytes !== null) return { bytes, source: "cgroup" };
    }
    const bytes = readDiskStats(diskStatsPath);
    if (bytes !== null) return { bytes, source: "diskstats" };
    return null;
}

function formatBytes(bytes) {
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
    return `${Math.round(bytes / 1e6)} MB`;
}

function describeWrites(bytes, budgetGb = DEFAULT_BUDGET_GB) {
    const share = ((bytes / 1e9 / budgetGb) * 100).toFixed(1);
    return `This job wrote ${formatBytes(bytes)} to the runner's disk (${share}% of the ${budgetGb} GB/day budget)`;
}

function start(read = readWritten, saveState = core.saveState) {
    const written = read();
    if (written === null) {
        console.warn("Skipping the disk writes, there is no write counter on this platform");
        return null;
    }
    saveState("written", JSON.stringify(written));
    return written;
}

async function publishWrites(message, bytes, actions = core) {
    actions.notice(message, { title: "Disk writes" });
    actions.setOutput("bytes", bytes);
    try {
        await actions.summary.addRaw(`💾 ${message}`, true).write();
    } catch (err) {
        console.warn(`Skipping the job summary (${err.message})`);
    }
}

async function finish(
    getInput = core.getInput,
    getState = core.getState,
    read = readWritten,
    publish = publishWrites
) {
    let before = null;
    try {
        before = JSON.parse(getState("written") || "null");
    } catch (err) {
        before = null;
    }
    if (before === null) {
        console.warn("Skipping the disk writes, the start of the job was not measured");
        return null;
    }
    const after = read();
    if (after === null || after.source !== before.source) {
        console.warn("Skipping the disk writes, the write counter is no longer the same");
        return null;
    }
    if (after.bytes < before.bytes) {
        console.warn("Skipping the disk writes, the write counter went backwards (eg: a restart)");
        return null;
    }
    console.log(
        `Measured from ${after.source === "cgroup" ? "the cgroup of the job" : "the whole disks of the machine"}`
    );
    const budget = Number(getInput("budget-gb"));
    const bytes = after.bytes - before.bytes;
    const message = describeWrites(bytes, budget > 0 ? budget : DEFAULT_BUDGET_GB);
    await publish(message, bytes);
    return message;
}

async function action(
    getState = core.getState,
    saveState = core.saveState,
    steps = { start, finish }
) {
    try {
        // the same file runs as the main step, measuring the start of the
        // job, and as the post step, reporting what the job wrote since,
        // never failing the job, as the report is only informative
        if (getState("isPost") === "true") {
            await steps.finish();
        } else {
            saveState("isPost", "true");
            steps.start();
        }
    } catch (error) {
        console.warn(`Failed to report the disk writes (${error.message})`);
    }
}

if (require.main === module) {
    action();
}

module.exports = {
    readText,
    readCgroup,
    readIoStat,
    readDiskStats,
    readWritten,
    formatBytes,
    describeWrites,
    start,
    publishWrites,
    finish,
    action
};
