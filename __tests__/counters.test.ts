/**
 * Unit tests for the reading of the write counters, src/counters.ts
 */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readCgroup, readDiskStats, readIoStat, readText, readWritten } from "../src/counters.js";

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
    it("reads the largest bytes written among the devices", () => {
        const root = makeTree({ "io.stat": IO_STAT });
        expect(readIoStat(join(root, "io.stat"))).toBe(7000);
    });

    it("is zero for a cgroup that wrote nothing yet", () => {
        const root = makeTree({ "io.stat": "" });
        expect(readIoStat(join(root, "io.stat"))).toBe(0);
    });

    it("is null without an io.stat file", () => {
        expect(readIoStat(join(MISSING, "io.stat"))).toBeNull();
    });
});

describe("readDiskStats", () => {
    it("sums the sectors written to the whole disks only", () => {
        const root = makeTree({ diskstats: DISK_STATS });
        // sda (4), vda (10), nvme0n1 (2) and mmcblk0 (1) sectors of 512 bytes
        expect(readDiskStats(join(root, "diskstats"))).toBe(17 * 512);
    });

    it("ignores the short and empty lines", () => {
        const root = makeTree({ diskstats: "   8       0 sda 100\n\n" });
        expect(readDiskStats(join(root, "diskstats"))).toBe(0);
    });

    it("is null without a diskstats file", () => {
        expect(readDiskStats(join(MISSING, "diskstats"))).toBeNull();
    });
});

describe("readWritten", () => {
    it("prefers the io.stat of the cgroup of the process", () => {
        const root = makeTree({
            cgroup: "0::/system.slice/docker-1234.scope\n",
            "fs/system.slice/docker-1234.scope/io.stat": IO_STAT,
            diskstats: DISK_STATS
        });
        expect(readWritten(join(root, "cgroup"), join(root, "fs"), join(root, "diskstats"))).toEqual({
            bytes: 7000,
            source: "cgroup"
        });
    });

    it("falls back to the whole disks without an io.stat", () => {
        const root = makeTree({ cgroup: "0::/\n", diskstats: DISK_STATS });
        expect(readWritten(join(root, "cgroup"), join(root, "fs"), join(root, "diskstats"))).toEqual({
            bytes: 17 * 512,
            source: "diskstats"
        });
    });

    it("falls back to the whole disks with only cgroup v1", () => {
        const root = makeTree({ cgroup: "12:memory:/docker/1234\n", diskstats: DISK_STATS });
        expect(readWritten(join(root, "cgroup"), join(root, "fs"), join(root, "diskstats"))).toEqual({
            bytes: 17 * 512,
            source: "diskstats"
        });
    });

    it("is null without any write counter", () => {
        const root = makeTree({});
        expect(
            readWritten(join(root, "cgroup"), join(root, "fs"), join(root, "diskstats"))
        ).toBeNull();
    });
});

describe("the default paths", () => {
    itOnLinux("read the cgroup v2 of this process", () => {
        expect(readCgroup()).toMatch(/^\//);
    });

    itOnLinux("read the whole disks of this machine", () => {
        expect(readDiskStats()).toBeGreaterThanOrEqual(0);
    });

    itOnLinux("read the writes of this process from one of its counters", () => {
        const written = readWritten();
        expect(written?.bytes).toBeGreaterThanOrEqual(0);
        expect(["cgroup", "diskstats"]).toContain(written?.source);
    });
});
