import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The whole disks (eg: sda, vda, nvme0n1 or mmcblk0), leaving out their
 * partitions and the devices stacked on them (eg: dm-0 or md2), which
 * would count the same write once more for each layer.
 */
const WHOLE_DISK = /^((s|v|h|xv)d[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;

/**
 * The bytes written so far, and the counter they were read from.
 */
export type Written = {
    bytes: number;
    source: "cgroup" | "diskstats";
};

/**
 * Reads the contents of a text file.
 *
 * @param filePath The path of the file to read.
 * @returns The contents of the file, or null when it can not be read.
 */
export function readText(filePath: string): string | null {
    try {
        return readFileSync(filePath, "utf8");
    } catch {
        return null;
    }
}

/**
 * Reads the path of the cgroup v2 of the process (its "0::" entry), absent
 * on the machines with only cgroup v1 and on the other platforms.
 *
 * @param cgroupPath The path of the cgroup file of the process.
 * @returns The path of the cgroup, or null without a cgroup v2.
 */
export function readCgroup(cgroupPath = "/proc/self/cgroup"): string | null {
    const text = readText(cgroupPath);
    if (text === null) return null;
    const entry = text.split("\n").find(line => line.startsWith("0::"));
    return entry ? entry.slice(3).trim() : null;
}

/**
 * Reads the largest bytes written among the devices of a cgroup, as the
 * stacked devices (eg: dm-0 on vda) each count the same write.
 *
 * @param ioStatPath The path of the io.stat file of the cgroup.
 * @returns The bytes written, or null without an io.stat file.
 */
export function readIoStat(ioStatPath: string): number | null {
    const text = readText(ioStatPath);
    if (text === null) return null;
    const written = text
        .split("\n")
        .map(line => /\bwbytes=(\d+)/.exec(line))
        .filter(match => match !== null)
        .map(match => Number(match[1]));
    return written.length ? Math.max(...written) : 0;
}

/**
 * Reads the sectors written to the whole disks of the machine, in bytes.
 *
 * @param diskStatsPath The path of the diskstats file of the machine.
 * @returns The bytes written, or null without a diskstats file.
 */
export function readDiskStats(diskStatsPath = "/proc/diskstats"): number | null {
    const text = readText(diskStatsPath);
    if (text === null) return null;
    return text
        .split("\n")
        .map(line => line.trim().split(/\s+/))
        .filter(fields => fields.length > 9 && WHOLE_DISK.test(fields[2]))
        .reduce((total, fields) => total + Number(fields[9]) * 512, 0);
}

/**
 * Reads the writes of the cgroup of the job (eg: the container of a
 * self-hosted runner), falling back to the ones of the whole disks of the
 * machine.
 *
 * @param cgroupPath The path of the cgroup file of the process.
 * @param cgroupRoot The path where the cgroup v2 hierarchy is mounted.
 * @param diskStatsPath The path of the diskstats file of the machine.
 * @returns The bytes written and their counter, or null without any.
 */
export function readWritten(
    cgroupPath = "/proc/self/cgroup",
    cgroupRoot = "/sys/fs/cgroup",
    diskStatsPath = "/proc/diskstats"
): Written | null {
    const cgroup = readCgroup(cgroupPath);
    if (cgroup !== null) {
        const bytes = readIoStat(join(cgroupRoot, cgroup, "io.stat"));
        if (bytes !== null) return { bytes, source: "cgroup" };
    }
    const bytes = readDiskStats(diskStatsPath);
    if (bytes !== null) return { bytes, source: "diskstats" };
    return null;
}
