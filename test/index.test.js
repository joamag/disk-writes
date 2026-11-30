const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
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
} = require("../index.js");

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

function makeTree(files) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "disk-writes-")));
    for (const [name, contents] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        fs.writeFileSync(path.join(root, name), contents);
    }
    return root;
}

function makeFakeActions(failSummary = false) {
    const calls = { notice: [], output: [], summary: [] };
    const actions = {
        notice: (message, properties) => calls.notice.push([message, properties]),
        setOutput: (name, value) => calls.output.push([name, value]),
        summary: {
            addRaw: (text, eol) => {
                calls.summary.push([text, eol]);
                return actions.summary;
            },
            write: async () => {
                if (failSummary) throw new Error("no summary file");
            }
        }
    };
    actions.calls = calls;
    return actions;
}

function captureConsole() {
    const original = { log: console.log, warn: console.warn, error: console.error };
    const captured = { log: [], warn: [], error: [] };
    console.log = (...args) => captured.log.push(args.join(" "));
    console.warn = (...args) => captured.warn.push(args.join(" "));
    console.error = (...args) => captured.error.push(args.join(" "));
    return {
        captured,
        restore: () => {
            console.log = original.log;
            console.warn = original.warn;
            console.error = original.error;
        }
    };
}

test("readText reads the contents of a file", () => {
    const root = makeTree({ "file.txt": "contents" });
    assert.equal(readText(path.join(root, "file.txt")), "contents");
});

test("readText is null when the file does not exist", () => {
    assert.equal(readText(path.join(os.tmpdir(), "disk-writes-missing", "file.txt")), null);
});

test(
    "readText is null when the file can not be read",
    { skip: process.platform === "win32" || (process.getuid && process.getuid() === 0) },
    () => {
        const root = makeTree({ "file.txt": "contents" });
        fs.chmodSync(path.join(root, "file.txt"), 0o000);
        assert.equal(readText(path.join(root, "file.txt")), null);
    }
);

test("readCgroup reads the path of the cgroup v2 of the process", () => {
    const root = makeTree({ cgroup: "0::/system.slice/docker-1234.scope\n" });
    assert.equal(readCgroup(path.join(root, "cgroup")), "/system.slice/docker-1234.scope");
});

test("readCgroup reads the root path inside a container with its own cgroup namespace", () => {
    const root = makeTree({ cgroup: "0::/\n" });
    assert.equal(readCgroup(path.join(root, "cgroup")), "/");
});

test("readCgroup is null with only cgroup v1", () => {
    const root = makeTree({ cgroup: "12:memory:/docker/1234\n11:blkio:/docker/1234\n" });
    assert.equal(readCgroup(path.join(root, "cgroup")), null);
});

test("readCgroup is null without a cgroup file", () => {
    assert.equal(readCgroup(path.join(os.tmpdir(), "disk-writes-missing", "cgroup")), null);
});

test("readIoStat reads the largest bytes written among the devices", () => {
    const root = makeTree({ "io.stat": IO_STAT });
    assert.equal(readIoStat(path.join(root, "io.stat")), 7000);
});

test("readIoStat is zero for a cgroup that wrote nothing yet", () => {
    const root = makeTree({ "io.stat": "" });
    assert.equal(readIoStat(path.join(root, "io.stat")), 0);
});

test("readIoStat is null without an io.stat file", () => {
    assert.equal(readIoStat(path.join(os.tmpdir(), "disk-writes-missing", "io.stat")), null);
});

test("readDiskStats sums the sectors written to the whole disks only", () => {
    const root = makeTree({ diskstats: DISK_STATS });
    // sda (4), vda (10), nvme0n1 (2) and mmcblk0 (1) sectors of 512 bytes
    assert.equal(readDiskStats(path.join(root, "diskstats")), 17 * 512);
});

test("readDiskStats ignores the short and empty lines", () => {
    const root = makeTree({ diskstats: "   8       0 sda 100\n\n" });
    assert.equal(readDiskStats(path.join(root, "diskstats")), 0);
});

test("readDiskStats is null without a diskstats file", () => {
    assert.equal(readDiskStats(path.join(os.tmpdir(), "disk-writes-missing", "diskstats")), null);
});

test("readWritten prefers the io.stat of the cgroup of the process", () => {
    const root = makeTree({
        cgroup: "0::/system.slice/docker-1234.scope\n",
        "fs/system.slice/docker-1234.scope/io.stat": IO_STAT,
        diskstats: DISK_STATS
    });
    assert.deepEqual(
        readWritten(path.join(root, "cgroup"), path.join(root, "fs"), path.join(root, "diskstats")),
        { bytes: 7000, source: "cgroup" }
    );
});

test("readWritten falls back to the whole disks without an io.stat", () => {
    const root = makeTree({ cgroup: "0::/\n", diskstats: DISK_STATS });
    assert.deepEqual(
        readWritten(path.join(root, "cgroup"), path.join(root, "fs"), path.join(root, "diskstats")),
        { bytes: 17 * 512, source: "diskstats" }
    );
});

test("readWritten falls back to the whole disks with only cgroup v1", () => {
    const root = makeTree({ cgroup: "12:memory:/docker/1234\n", diskstats: DISK_STATS });
    assert.deepEqual(
        readWritten(path.join(root, "cgroup"), path.join(root, "fs"), path.join(root, "diskstats")),
        { bytes: 17 * 512, source: "diskstats" }
    );
});

test("readWritten is null without any write counter", () => {
    const root = makeTree({});
    assert.equal(
        readWritten(path.join(root, "cgroup"), path.join(root, "fs"), path.join(root, "diskstats")),
        null
    );
});

test("formatBytes uses megabytes below a gigabyte", () => {
    assert.equal(formatBytes(0), "0 MB");
    assert.equal(formatBytes(449_600_000), "450 MB");
    assert.equal(formatBytes(999_000_000), "999 MB");
});

test("formatBytes uses gigabytes from a gigabyte", () => {
    assert.equal(formatBytes(1e9), "1.0 GB");
    assert.equal(formatBytes(3_240_000_000), "3.2 GB");
});

test("describeWrites compares the writes with the daily budget", () => {
    assert.equal(
        describeWrites(3_200_000_000, 200),
        "This job wrote 3.2 GB to the runner's disk (1.6% of the 200 GB/day budget)"
    );
});

test("describeWrites uses the default budget of 200 GB a day", () => {
    assert.equal(
        describeWrites(450_000_000),
        "This job wrote 450 MB to the runner's disk (0.2% of the 200 GB/day budget)"
    );
});

test("start saves the write counter in the state of the action", () => {
    const saved = [];
    const written = start(
        () => ({ bytes: 7000, source: "cgroup" }),
        (name, value) => saved.push([name, value])
    );
    assert.deepEqual(written, { bytes: 7000, source: "cgroup" });
    assert.deepEqual(saved, [["written", '{"bytes":7000,"source":"cgroup"}']]);
});

test("start skips when there is no write counter", () => {
    const saved = [];
    const cap = captureConsole();
    try {
        assert.equal(
            start(
                () => null,
                (name, value) => saved.push([name, value])
            ),
            null
        );
    } finally {
        cap.restore();
    }
    assert.deepEqual(saved, []);
    assert.match(cap.captured.warn[0], /no write counter/);
});

test("publishWrites shows the writes as a notice, an output and in the summary", async () => {
    const actions = makeFakeActions();
    await publishWrites("This job wrote 1.0 GB", 1e9, actions);
    assert.deepEqual(actions.calls.notice, [["This job wrote 1.0 GB", { title: "Disk writes" }]]);
    assert.deepEqual(actions.calls.output, [["bytes", 1e9]]);
    assert.deepEqual(actions.calls.summary, [["💾 This job wrote 1.0 GB", true]]);
});

test("publishWrites keeps going when the summary can not be written", async () => {
    const actions = makeFakeActions(true);
    const cap = captureConsole();
    try {
        await publishWrites("This job wrote 1.0 GB", 1e9, actions);
    } finally {
        cap.restore();
    }
    assert.equal(actions.calls.notice.length, 1);
    assert.match(cap.captured.warn[0], /Skipping the job summary \(no summary file\)/);
});

function makeFinish(state, after, budget = "200") {
    const published = [];
    const run = () =>
        finish(
            () => budget,
            name => (name === "written" ? state : ""),
            () => after,
            async (message, bytes) => published.push([message, bytes])
        );
    return { run, published };
}

test("finish reports what the job wrote since its start", async () => {
    const { run, published } = makeFinish('{"bytes":1000000000,"source":"cgroup"}', {
        bytes: 4_200_000_000,
        source: "cgroup"
    });
    const cap = captureConsole();
    let message;
    try {
        message = await run();
    } finally {
        cap.restore();
    }
    assert.equal(
        message,
        "This job wrote 3.2 GB to the runner's disk (1.6% of the 200 GB/day budget)"
    );
    assert.deepEqual(published, [[message, 3_200_000_000]]);
    assert.deepEqual(cap.captured.log, ["Measured from the cgroup of the job"]);
});

test("finish compares the writes with the budget given", async () => {
    const { run } = makeFinish(
        '{"bytes":0,"source":"diskstats"}',
        { bytes: 1e9, source: "diskstats" },
        "50"
    );
    const cap = captureConsole();
    try {
        assert.equal(
            await run(),
            "This job wrote 1.0 GB to the runner's disk (2.0% of the 50 GB/day budget)"
        );
    } finally {
        cap.restore();
    }
    assert.deepEqual(cap.captured.log, ["Measured from the whole disks of the machine"]);
});

test("finish uses the default budget when the one given is not valid", async () => {
    for (const budget of ["", "none", "0", "-5"]) {
        const { run } = makeFinish(
            '{"bytes":0,"source":"cgroup"}',
            { bytes: 2e9, source: "cgroup" },
            budget
        );
        const cap = captureConsole();
        try {
            assert.match(await run(), /\(1\.0% of the 200 GB\/day budget\)$/);
        } finally {
            cap.restore();
        }
    }
});

test("finish skips when the start of the job was not measured", async () => {
    for (const state of ["", "{not json"]) {
        const { run, published } = makeFinish(state, { bytes: 1e9, source: "cgroup" });
        const cap = captureConsole();
        try {
            assert.equal(await run(), null);
        } finally {
            cap.restore();
        }
        assert.deepEqual(published, []);
        assert.match(cap.captured.warn[0], /start of the job was not measured/);
    }
});

test("finish skips when the write counter is gone or another one", async () => {
    for (const after of [null, { bytes: 1e9, source: "diskstats" }]) {
        const { run, published } = makeFinish('{"bytes":0,"source":"cgroup"}', after);
        const cap = captureConsole();
        try {
            assert.equal(await run(), null);
        } finally {
            cap.restore();
        }
        assert.deepEqual(published, []);
        assert.match(cap.captured.warn[0], /no longer the same/);
    }
});

test("finish skips when the write counter went backwards", async () => {
    const { run, published } = makeFinish('{"bytes":5000,"source":"cgroup"}', {
        bytes: 1000,
        source: "cgroup"
    });
    const cap = captureConsole();
    try {
        assert.equal(await run(), null);
    } finally {
        cap.restore();
    }
    assert.deepEqual(published, []);
    assert.match(cap.captured.warn[0], /went backwards/);
});

test("action measures the start of the job in the main step", async () => {
    const saved = [];
    const steps = { start: () => saved.push(["start"]), finish: async () => saved.push(["finish"]) };
    await action(
        () => "",
        (name, value) => saved.push([name, value]),
        steps
    );
    assert.deepEqual(saved, [["isPost", "true"], ["start"]]);
});

test("action reports the writes of the job in the post step", async () => {
    const saved = [];
    const steps = { start: () => saved.push(["start"]), finish: async () => saved.push(["finish"]) };
    await action(
        name => (name === "isPost" ? "true" : ""),
        (name, value) => saved.push([name, value]),
        steps
    );
    assert.deepEqual(saved, [["finish"]]);
});

test("action never fails the job, warning instead", async () => {
    const steps = {
        start: () => {
            throw new Error("boom");
        },
        finish: async () => {}
    };
    const cap = captureConsole();
    try {
        await action(
            () => "",
            () => {},
            steps
        );
    } finally {
        cap.restore();
    }
    assert.match(cap.captured.warn[0], /Failed to report the disk writes \(boom\)/);
});
