/**
 * Unit tests for the main and post steps of the action, src/main.ts
 *
 * The core module and the write counters are mocked, so that the actual
 * "@actions/core" module and the counters of this machine are not used.
 */

import { jest } from "@jest/globals";
import type * as actions from "@actions/core";
import type { Written } from "../src/counters.js";
import * as core from "../__fixtures__/core.js";
import { readWritten } from "../__fixtures__/counters.js";

// mocks should be declared before the module being tested is imported
jest.unstable_mockModule("@actions/core", () => core);
jest.unstable_mockModule("../src/counters.js", () => ({ readWritten }));

// the module being tested is imported dynamically, so that the mocks are
// used in place of the actual dependencies
const { start, readStart, measureWrites, publishWrites, finish, run } =
    await import("../src/main.js");

function cgroup(devices: Record<string, number>, pending: number | null = 0): Written {
    return { devices, pending, source: "cgroup" };
}

function diskstats(devices: Record<string, number>, pending: number | null = 0): Written {
    return { devices, pending, source: "diskstats" };
}

function mockState(state: Record<string, string>): void {
    core.getState.mockImplementation(name => state[name] ?? "");
}

function mockStart(written: Written): void {
    mockState({ written: JSON.stringify(written) });
}

describe("main.ts", () => {
    let warn: ReturnType<typeof jest.spyOn<Console, "warn">>;
    let log: ReturnType<typeof jest.spyOn<Console, "log">>;

    beforeEach(() => {
        core.getInput.mockReturnValue("200");
        core.summary.addRaw.mockReturnValue(core.summary as unknown as typeof actions.summary);
        core.summary.write.mockResolvedValue(core.summary as unknown as typeof actions.summary);
        warn = jest.spyOn(console, "warn").mockImplementation(() => {});
        log = jest.spyOn(console, "log").mockImplementation(() => {});
    });

    afterEach(() => {
        jest.resetAllMocks();
        jest.restoreAllMocks();
    });

    describe("start", () => {
        it("saves the write counters in the state of the action", () => {
            readWritten.mockReturnValue(cgroup({ "253:0": 7000 }, 100));
            expect(start()).toEqual(cgroup({ "253:0": 7000 }, 100));
            expect(core.saveState).toHaveBeenCalledWith(
                "written",
                '{"devices":{"253:0":7000},"pending":100,"source":"cgroup"}'
            );
        });

        it("skips when there is no write counter", () => {
            readWritten.mockReturnValue(null);
            expect(start()).toBeNull();
            expect(core.saveState).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith(expect.stringMatching(/no write counter/));
        });
    });

    describe("readStart", () => {
        it("reads the write counters saved at the start", () => {
            mockStart(cgroup({ "253:0": 7000 }, null));
            expect(readStart()).toEqual(cgroup({ "253:0": 7000 }, null));
        });

        it.each(["", "{not json", "null", '{"bytes":7000,"source":"cgroup"}', '{"devices":null}'])(
            "is null when the state is missing or not valid (%j)",
            state => {
                mockState({ written: state });
                expect(readStart()).toBeNull();
            }
        );
    });

    describe("measureWrites", () => {
        it("takes the device of the cgroup that wrote the most, not the largest counter", () => {
            // the bug of the difference of the largest counters: A at 1 TB, unchanged,
            // hid the 1 GB written to B
            const before = cgroup({ A: 1e12, B: 0 });
            const after = cgroup({ A: 1e12, B: 1e9 });
            expect(measureWrites(before, after)).toEqual({ bytes: 1e9, backwards: [] });
        });

        it("counts the same write of the stacked devices of a cgroup once", () => {
            const before = cgroup({ "252:0": 5000, "253:0": 4000 });
            const after = cgroup({ "252:0": 8000, "253:0": 7000 });
            expect(measureWrites(before, after)).toEqual({ bytes: 3000, backwards: [] });
        });

        it("sums the writes of the whole disks of a machine", () => {
            const before = diskstats({ sda: 1000, vda: 2000 });
            const after = diskstats({ sda: 1500, vda: 2700 });
            expect(measureWrites(before, after)).toEqual({ bytes: 1200, backwards: [] });
        });

        it("counts all of the counter of a device not seen at the start", () => {
            const before = cgroup({ A: 1000 });
            const after = cgroup({ A: 1000, B: 600 });
            expect(measureWrites(before, after)).toEqual({ bytes: 600, backwards: [] });
        });

        it("leaves out a device no longer seen", () => {
            const before = diskstats({ sda: 1000, sdb: 9000 });
            const after = diskstats({ sda: 1300 });
            expect(measureWrites(before, after)).toEqual({ bytes: 300, backwards: [] });
        });

        it("leaves out a device whose counter went backwards", () => {
            const before = diskstats({ sda: 1000, sdb: 9000 });
            const after = diskstats({ sda: 1300, sdb: 10 });
            expect(measureWrites(before, after)).toEqual({ bytes: 300, backwards: ["sdb"] });
        });

        it("adds the bytes still waiting to be written that the job added", () => {
            const before = cgroup({ A: 1000 }, 500);
            const after = cgroup({ A: 1000 }, 200_500);
            expect(measureWrites(before, after)).toEqual({ bytes: 200_000, backwards: [] });
        });

        it("takes off the bytes waiting at the start that were written during the job", () => {
            const before = cgroup({ A: 1000 }, 300);
            const after = cgroup({ A: 1800 }, 100);
            expect(measureWrites(before, after)).toEqual({ bytes: 600, backwards: [] });
        });

        it("is never below zero", () => {
            const before = cgroup({ A: 1000 }, 5000);
            const after = cgroup({ A: 1100 }, 0);
            expect(measureWrites(before, after)).toEqual({ bytes: 0, backwards: [] });
        });

        it.each([
            [null, 900],
            [900, null]
        ])("leaves out the bytes waiting when one of them is unknown (%j, %j)", (start, end) => {
            const before = cgroup({ A: 1000 }, start);
            const after = cgroup({ A: 1500 }, end);
            expect(measureWrites(before, after)).toEqual({ bytes: 500, backwards: [] });
        });

        it("is zero for a cgroup without devices", () => {
            expect(measureWrites(cgroup({}), cgroup({}))).toEqual({ bytes: 0, backwards: [] });
        });
    });

    describe("publishWrites", () => {
        it("shows the writes as a notice and in the summary", async () => {
            await publishWrites("This job wrote 1.0 GB");
            expect(core.notice).toHaveBeenCalledWith("This job wrote 1.0 GB", {
                title: "Disk writes"
            });
            expect(core.summary.addRaw).toHaveBeenCalledWith("💾 This job wrote 1.0 GB", true);
            expect(core.summary.write).toHaveBeenCalled();
        });

        it("keeps going when the summary can not be written", async () => {
            core.summary.write.mockRejectedValue(new Error("no summary file"));
            await publishWrites("This job wrote 1.0 GB");
            expect(core.notice).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenCalledWith("Skipping the job summary (no summary file)");
        });
    });

    describe("finish", () => {
        it("reports what the job wrote since its start", async () => {
            mockStart(cgroup({ "253:0": 1e9 }));
            readWritten.mockReturnValue(cgroup({ "253:0": 4.2e9 }));
            const message = await finish();
            expect(message).toBe(
                "This job wrote 3.2 GB to the runner's disk (1.6% of the 200 GB/day budget)"
            );
            expect(core.notice).toHaveBeenCalledWith(message, { title: "Disk writes" });
            expect(log).toHaveBeenCalledWith("Measured from the cgroup of the job");
            expect(core.debug).not.toHaveBeenCalled();
        });

        it("counts the writes still waiting to be written at the end", async () => {
            mockStart(cgroup({ "253:0": 0 }, 0));
            readWritten.mockReturnValue(cgroup({ "253:0": 0 }, 209_715_200));
            expect(await finish()).toBe(
                "This job wrote 210 MB to the runner's disk (0.1% of the 200 GB/day budget)"
            );
        });

        it("notes when the bytes waiting to be written can not be read", async () => {
            mockStart(cgroup({ "253:0": 0 }, null));
            readWritten.mockReturnValue(cgroup({ "253:0": 1e9 }, null));
            expect(await finish()).toMatch(/^This job wrote 1\.0 GB/);
            expect(core.debug).toHaveBeenCalledWith(
                "Skipping the pending writes, their counter can not be read"
            );
        });

        it("compares the writes with the budget given", async () => {
            mockStart(diskstats({ sda: 0 }));
            readWritten.mockReturnValue(diskstats({ sda: 1e9 }));
            core.getInput.mockReturnValue("50");
            expect(await finish()).toBe(
                "This job wrote 1.0 GB to the runner's disk (2.0% of the 50 GB/day budget)"
            );
            expect(log).toHaveBeenCalledWith("Measured from the whole disks of the machine");
        });

        it.each(["", "none", "0", "-5", "Infinity", "1e309"])(
            "uses the default budget when the one given is not valid (%j)",
            async budget => {
                mockStart(cgroup({ A: 0 }));
                readWritten.mockReturnValue(cgroup({ A: 2e9 }));
                core.getInput.mockReturnValue(budget);
                expect(await finish()).toMatch(/\(1\.0% of the 200 GB\/day budget\)$/);
            }
        );

        it("skips when the start of the job was not measured", async () => {
            mockState({ written: "" });
            readWritten.mockReturnValue(cgroup({ A: 1e9 }));
            expect(await finish()).toBeNull();
            expect(core.notice).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith(
                expect.stringMatching(/start of the job was not measured/)
            );
        });

        it.each([null, diskstats({ sda: 1e9 })])(
            "skips when the write counter is gone or another one (%j)",
            async after => {
                mockStart(cgroup({ A: 0 }));
                readWritten.mockReturnValue(after);
                expect(await finish()).toBeNull();
                expect(core.notice).not.toHaveBeenCalled();
                expect(warn).toHaveBeenCalledWith(expect.stringMatching(/no longer the same/));
            }
        );

        it("skips when all the devices went backwards", async () => {
            mockStart(cgroup({ A: 5000, B: 6000 }));
            readWritten.mockReturnValue(cgroup({ A: 1000, B: 2000 }));
            expect(await finish()).toBeNull();
            expect(core.notice).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith(expect.stringMatching(/went backwards/));
        });

        it("leaves out a device that went backwards, reporting the others", async () => {
            mockStart(diskstats({ sda: 0, sdb: 5000 }));
            readWritten.mockReturnValue(diskstats({ sda: 1e9, sdb: 1000 }));
            expect(await finish()).toMatch(/^This job wrote 1\.0 GB/);
            expect(warn).toHaveBeenCalledWith(
                "Skipping the writes of sdb, its counter went backwards (eg: a restart)"
            );
        });
    });

    describe("run", () => {
        it("measures the start of the job in the main step", async () => {
            mockState({});
            readWritten.mockReturnValue(cgroup({ "253:0": 7000 }));
            await run();
            expect(core.saveState.mock.calls).toEqual([
                ["isPost", "true"],
                ["written", '{"devices":{"253:0":7000},"pending":0,"source":"cgroup"}']
            ]);
            expect(core.notice).not.toHaveBeenCalled();
        });

        it("reports the writes of the job in the post step", async () => {
            mockState({ isPost: "true", written: JSON.stringify(cgroup({ "253:0": 0 })) });
            readWritten.mockReturnValue(cgroup({ "253:0": 2e9 }));
            await run();
            expect(core.saveState).not.toHaveBeenCalled();
            expect(core.notice).toHaveBeenCalledWith(
                "This job wrote 2.0 GB to the runner's disk (1.0% of the 200 GB/day budget)",
                { title: "Disk writes" }
            );
        });

        it("never fails the job, warning instead", async () => {
            mockState({});
            readWritten.mockImplementation(() => {
                throw new Error("boom");
            });
            await expect(run()).resolves.toBeUndefined();
            expect(warn).toHaveBeenCalledWith("Failed to report the disk writes (boom)");
        });
    });
});
