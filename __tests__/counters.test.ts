/**
 * Unit tests for the reading of the write counters, src/counters.ts
 */

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
    readCgroup,
    readDiskStats,
    readIoStat,
    readMemInfo,
    readMemoryStat,
    readText,
    readWritten
} from "../src/counters.js";

const IO_STAT = [
    "252:0 rbytes=1000 wbytes=7000 rios=10 wios=20 dbytes=0 dios=0",
    "253:0 rbytes=900 wbytes=6500 rios=9 wios=19 dbytes=0 dios=0",
    ""
].join("\n");

const DISK_STATS = [
    "   8       0 sda 100 0 2000 50 300 0 4 60 0 70 110 0 0 0 0",
    "   8       1 sda1 90 0 1800 45 280 0 3 55 0 65 100 0 0 0 0",
    " 252       0 vda 10 0 200 5 30 0 10 6 0 7 11 0 0 0 0",
    " 253       0 dm-0 10 0 200 5 30 0 10 6 0 7 11 0 0 0 0",
    "   9       2 md2 10 0 200 5 30 0 100 6 0 7 11 0 0 0 0",
    " 259       0 nvme0n1 10 0 200 5 30 0 2 6 0 7 11 0 0 0 0",
    " 259       1 nvme0n1p1 10 0 200 5 30 0 1 6 0 7 11 0 0 0 0",
    " 179       0 mmcblk0 10 0 200 5 30 0 1 6 0 7 11 0 0 0 0",
    "   7       0 loop0 10 0 200 5 30 0 1000 6 0 7 11 0 0 0 0",
    "   1       0 ram0 10 0 200 5 30 0 1000 6 0 7 11 0 0 0 0",
    " 251       0 zram0 10 0 200 5 30 0 1000 6 0 7 11 0 0 0 0",
    ""
].join("\n");

const MEMORY_STAT = [
    "anon 1000",
    "file 9000",
    "file_dirty 3000",
    "file_writeback 1000",
    "file_mapped 500",
    ""
].join("\n");

const MEM_INFO = [
    "MemTotal:       32000000 kB",
    "Dirty:              2048 kB",
    "Writeback:           512 kB",
    "WritebackTmp:          0 kB",
    ""
].join("\n");

const MISSING = join(tmpdir(), "disk-writes-missing");

function makeTree(files: Record<string, string>): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "disk-writes-")));
    for (const [name, contents] of Object.entries(files)) {
        mkdirSync(dirname(join(root, name)), { recursive: true });
        writeFileSync(join(root, name), contents);
    }
    return root;
}

const itUnlessRoot = process.platform === "win32" || process.getuid?.() === 0 ? it.skip : it;

const itOnLinux = process.platform === "linux" ? it : it.skip;

const itOnCgroupV2 = process.platform === "linux" && readCgroup() !== null ? it : it.skip;

describe("readText", () => {
    it("reads the contents of a file", () => {
        const root = makeTree({ "file.txt": "contents" });
        expect(readText(join(root, "file.txt"))).toBe("contents");
    });

    it("is null when the file does not exist", () => {
        expect(readText(join(MISSING, "file.txt"))).toBeNull();
    });

    itUnlessRoot("is null when the file can not be read", () => {
        const root = makeTree({ "file.txt": "contents" });
        chmodSync(join(root, "file.txt"), 0o000);
        expect(readText(join(root, "file.txt"))).toBeNull();
    });
});

describe("readCgroup", () => {
    it("reads the path of the cgroup v2 of the process", () => {
        const root = makeTree({ cgroup: "0::/system.slice/docker-1234.scope\n" });
        expect(readCgroup(join(root, "cgroup"))).toBe("/system.slice/docker-1234.scope");
    });

    it("reads the root path inside a container with its own cgroup namespace", () => {
        const root = makeTree({ cgroup: "0::/\n" });
        expect(readCgroup(join(root, "cgroup"))).toBe("/");
    });

    it("is null with only cgroup v1", () => {
        const root = makeTree({ cgroup: "12:memory:/docker/1234\n11:blkio:/docker/1234\n" });
        expect(readCgroup(join(root, "cgroup"))).toBeNull();
    });

    it("is null without a cgroup file", () => {
        expect(readCgroup(join(MISSING, "cgroup"))).toBeNull();
    });
});

describe("readIoStat", () => {
    it("reads the bytes written to each device", () => {
        const root = makeTree({ "io.stat": IO_STAT });
        expect(readIoStat(join(root, "io.stat"))).toEqual({ "252:0": 7000, "253:0": 6500 });
    });

    it("is empty for a cgroup that wrote nothing yet", () => {
        const root = makeTree({ "io.stat": "" });
        expect(readIoStat(join(root, "io.stat"))).toEqual({});
    });

    it("is null without an io.stat file", () => {
        expect(readIoStat(join(MISSING, "io.stat"))).toBeNull();
    });
});

describe("readMemoryStat", () => {
    it("reads the dirty bytes, leaving out the ones being written back", () => {
        const root = makeTree({ "memory.stat": MEMORY_STAT });
        expect(readMemoryStat(join(root, "memory.stat"))).toBe(3000);
    });

    it("is zero without dirty bytes", () => {
        const root = makeTree({ "memory.stat": "anon 1000\nfile 9000\n" });
        expect(readMemoryStat(join(root, "memory.stat"))).toBe(0);
    });

    it("is null without a memory.stat file", () => {
        expect(readMemoryStat(join(MISSING, "memory.stat"))).toBeNull();
    });
});

describe("readDiskStats", () => {
    it("reads the sectors written to each whole disk only", () => {
        const root = makeTree({ diskstats: DISK_STATS });
        expect(readDiskStats(join(root, "diskstats"))).toEqual({
            sda: 4 * 512,
            vda: 10 * 512,
            nvme0n1: 2 * 512,
            mmcblk0: 1 * 512
        });
    });

    it("ignores the short and empty lines", () => {
        const root = makeTree({ diskstats: "   8       0 sda 100\n\n" });
        expect(readDiskStats(join(root, "diskstats"))).toEqual({});
    });

    it("is null without a diskstats file", () => {
        expect(readDiskStats(join(MISSING, "diskstats"))).toBeNull();
    });
});

describe("readMemInfo", () => {
    it("sums the dirty bytes and the ones being written back", () => {
        const root = makeTree({ meminfo: MEM_INFO });
        expect(readMemInfo(join(root, "meminfo"))).toBe((2048 + 512) * 1024);
    });

    it("is zero without dirty bytes", () => {
        const root = makeTree({ meminfo: "MemTotal:       32000000 kB\n" });
        expect(readMemInfo(join(root, "meminfo"))).toBe(0);
    });

    it("is null without a meminfo file", () => {
        expect(readMemInfo(join(MISSING, "meminfo"))).toBeNull();
    });
});

describe("readWritten", () => {
    function read(root: string) {
        return readWritten(
            join(root, "cgroup"),
            join(root, "fs"),
            join(root, "diskstats"),
            join(root, "meminfo")
        );
    }

    it("prefers the io.stat and the memory.stat of the cgroup of the process", () => {
        const root = makeTree({
            cgroup: "0::/system.slice/docker-1234.scope\n",
            "fs/system.slice/docker-1234.scope/io.stat": IO_STAT,
            "fs/system.slice/docker-1234.scope/memory.stat": MEMORY_STAT,
            diskstats: DISK_STATS,
            meminfo: MEM_INFO
        });
        expect(read(root)).toEqual({
            devices: { "252:0": 7000, "253:0": 6500 },
            pending: 3000,
            source: "cgroup"
        });
    });

    it("reads no pending bytes without a memory.stat of the cgroup", () => {
        const root = makeTree({ cgroup: "0::/\n", "fs/io.stat": IO_STAT, meminfo: MEM_INFO });
        expect(read(root)).toEqual({
            devices: { "252:0": 7000, "253:0": 6500 },
            pending: null,
            source: "cgroup"
        });
    });

    it("falls back to the whole disks and the meminfo without an io.stat", () => {
        const root = makeTree({ cgroup: "0::/\n", diskstats: DISK_STATS, meminfo: MEM_INFO });
        expect(read(root)).toEqual({
            devices: { sda: 4 * 512, vda: 10 * 512, nvme0n1: 2 * 512, mmcblk0: 1 * 512 },
            pending: (2048 + 512) * 1024,
            source: "diskstats"
        });
    });

    it("falls back to the whole disks with only cgroup v1", () => {
        const root = makeTree({ cgroup: "12:memory:/docker/1234\n", diskstats: DISK_STATS });
        expect(read(root)).toEqual({
            devices: { sda: 4 * 512, vda: 10 * 512, nvme0n1: 2 * 512, mmcblk0: 1 * 512 },
            pending: null,
            source: "diskstats"
        });
    });

    it("is null without any write counter", () => {
        expect(read(makeTree({}))).toBeNull();
    });
});

describe("the default paths", () => {
    itOnCgroupV2("read the cgroup v2 of this process", () => {
        expect(readCgroup()).toMatch(/^\//);
    });

    itOnLinux("read the whole disks of this machine", () => {
        expect(typeof readDiskStats()).toBe("object");
    });

    itOnLinux("read the bytes of this machine waiting to be written", () => {
        expect(readMemInfo()).toBeGreaterThanOrEqual(0);
    });

    itOnLinux("read the writes of this process from one of its counters", () => {
        const written = readWritten();
        expect(typeof written?.devices).toBe("object");
        expect(["cgroup", "diskstats"]).toContain(written?.source);
    });
});
