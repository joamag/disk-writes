/**
 * Reads the write counters of the job: the io.stat of its cgroup v2, with the
 * bytes still waiting in its memory.stat, or else the whole disks of
 * /proc/diskstats, with the Dirty and Writeback of /proc/meminfo.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The whole disks (eg: sda, vda, nvme0n1 or mmcblk0), leaving out their
 * partitions and the devices stacked on them (eg: dm-0 or md2), which
 * would count the same write once more for each layer.
 */
const WHOLE_DISK = /^((s|v|h|xv)d[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;

/**
 * The bytes written so far to each device, the bytes still waiting to be
 * written (null when they can not be read), and the counter they were read
 * from.
 */
export type Written = {
    devices: Record<string, number>;
    pending: number | null;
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
 * Reads the bytes written to each device of a cgroup, by its major and
 * minor numbers (eg: 253:0).
 *
 * @param ioStatPath The path of the io.stat file of the cgroup.
 * @returns The bytes written by device, or null without an io.stat file.
 */
export function readIoStat(ioStatPath: string): Record<string, number> | null {
    const text = readText(ioStatPath);
    if (text === null) return null;
    const devices: Record<string, number> = {};
    for (const line of text.split("\n")) {
        const match = /^(\S+)\s.*\bwbytes=(\d+)/.exec(line);
        if (match) devices[match[1]] = Number(match[2]);
    }
    return devices;
}

/**
 * Reads the dirty bytes of a cgroup, still waiting to be written, leaving
 * out the ones being written back, as the io.stat of the cgroup already
 * counts a write once it is sent to the disk.
 *
 * @param memoryStatPath The path of the memory.stat file of the cgroup.
 * @returns The bytes waiting to be written, or null without the file.
 */
export function readMemoryStat(memoryStatPath: string): number | null {
    const text = readText(memoryStatPath);
    if (text === null) return null;
    return text
        .split("\n")
        .map(line => /^file_dirty (\d+)$/.exec(line.trim()))
        .filter(match => match !== null)
        .reduce((total, match) => total + Number(match[1]), 0);
}

/**
 * Reads the sectors written to each whole disk of the machine, in bytes.
 *
 * @param diskStatsPath The path of the diskstats file of the machine.
 * @returns The bytes written by disk, or null without a diskstats file.
 */
export function readDiskStats(diskStatsPath = "/proc/diskstats"): Record<string, number> | null {
    const text = readText(diskStatsPath);
    if (text === null) return null;
    const devices: Record<string, number> = {};
    for (const line of text.split("\n")) {
        const fields = line.trim().split(/\s+/);
        if (fields.length > 9 && WHOLE_DISK.test(fields[2])) {
            devices[fields[2]] = Number(fields[9]) * 512;
        }
    }
    return devices;
}

/**
 * Reads the bytes of the machine still waiting to be written, the dirty
 * ones and the ones being written back, as the diskstats of the machine
 * only count a write once the disk completes it.
 *
 * @param memInfoPath The path of the meminfo file of the machine.
 * @returns The bytes waiting to be written, or null without the file.
 */
export function readMemInfo(memInfoPath = "/proc/meminfo"): number | null {
    const text = readText(memInfoPath);
    if (text === null) return null;
    return text
        .split("\n")
        .map(line => /^(Dirty|Writeback):\s+(\d+) kB$/.exec(line.trim()))
        .filter(match => match !== null)
        .reduce((total, match) => total + Number(match[2]) * 1024, 0);
}

/**
 * Reads the writes of the cgroup of the job (eg: the container of a
 * self-hosted runner), falling back to the ones of the whole disks of the
 * machine.
 *
 * @param cgroupPath The path of the cgroup file of the process.
 * @param cgroupRoot The path where the cgroup v2 hierarchy is mounted.
 * @param diskStatsPath The path of the diskstats file of the machine.
 * @param memInfoPath The path of the meminfo file of the machine.
 * @returns The bytes written and their counter, or null without any.
 */
export function readWritten(
    cgroupPath = "/proc/self/cgroup",
    cgroupRoot = "/sys/fs/cgroup",
    diskStatsPath = "/proc/diskstats",
    memInfoPath = "/proc/meminfo"
): Written | null {
    const cgroup = readCgroup(cgroupPath);
    if (cgroup !== null) {
        const devices = readIoStat(join(cgroupRoot, cgroup, "io.stat"));
        if (devices !== null) {
            const pending = readMemoryStat(join(cgroupRoot, cgroup, "memory.stat"));
            return { devices, pending, source: "cgroup" };
        }
    }
    const devices = readDiskStats(diskStatsPath);
    if (devices !== null) return { devices, pending: readMemInfo(memInfoPath), source: "diskstats" };
    return null;
}
