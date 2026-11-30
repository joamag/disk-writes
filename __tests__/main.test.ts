/**
 * Unit tests for the main and post steps of the action, src/main.ts
 *
 * The core module and the write counters are mocked, so that the actual
 * "@actions/core" module and the counters of this machine are not used.
 */
import { jest } from "@jest/globals";
import type * as actions from "@actions/core";
import * as core from "../__fixtures__/core.js";
import { readWritten } from "../__fixtures__/counters.js";

// mocks should be declared before the module being tested is imported
jest.unstable_mockModule("@actions/core", () => core);
jest.unstable_mockModule("../src/counters.js", () => ({ readWritten }));

// the module being tested is imported dynamically, so that the mocks are
// used in place of the actual dependencies
const { start, publishWrites, finish, run } = await import("../src/main.js");

function mockState(state: Record<string, string>): void {
    core.getState.mockImplementation(name => state[name] ?? "");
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
        it("saves the write counter in the state of the action", () => {
            readWritten.mockReturnValue({ bytes: 7000, source: "cgroup" });
            expect(start()).toEqual({ bytes: 7000, source: "cgroup" });
            expect(core.saveState).toHaveBeenCalledWith(
                "written",
                '{"bytes":7000,"source":"cgroup"}'
            );
        });

        it("skips when there is no write counter", () => {
            readWritten.mockReturnValue(null);
            expect(start()).toBeNull();
            expect(core.saveState).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith(expect.stringMatching(/no write counter/));
        });
    });

    describe("publishWrites", () => {
        it("shows the writes as a notice, an output and in the summary", async () => {
            await publishWrites("This job wrote 1.0 GB", 1e9);
            expect(core.notice).toHaveBeenCalledWith("This job wrote 1.0 GB", {
                title: "Disk writes"
            });
            expect(core.setOutput).toHaveBeenCalledWith("bytes", 1e9);
            expect(core.summary.addRaw).toHaveBeenCalledWith("💾 This job wrote 1.0 GB", true);
            expect(core.summary.write).toHaveBeenCalled();
        });

        it("keeps going when the summary can not be written", async () => {
            core.summary.write.mockRejectedValue(new Error("no summary file"));
            await publishWrites("This job wrote 1.0 GB", 1e9);
            expect(core.notice).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenCalledWith("Skipping the job summary (no summary file)");
        });
    });

    describe("finish", () => {
        it("reports what the job wrote since its start", async () => {
            mockState({ written: '{"bytes":1000000000,"source":"cgroup"}' });
            readWritten.mockReturnValue({ bytes: 4_200_000_000, source: "cgroup" });
            const message = await finish();
            expect(message).toBe(
                "This job wrote 3.2 GB to the runner's disk (1.6% of the 200 GB/day budget)"
            );
            expect(core.notice).toHaveBeenCalledWith(message, { title: "Disk writes" });
            expect(core.setOutput).toHaveBeenCalledWith("bytes", 3_200_000_000);
            expect(log).toHaveBeenCalledWith("Measured from the cgroup of the job");
        });

        it("compares the writes with the budget given", async () => {
            mockState({ written: '{"bytes":0,"source":"diskstats"}' });
            readWritten.mockReturnValue({ bytes: 1e9, source: "diskstats" });
            core.getInput.mockReturnValue("50");
            expect(await finish()).toBe(
                "This job wrote 1.0 GB to the runner's disk (2.0% of the 50 GB/day budget)"
            );
            expect(log).toHaveBeenCalledWith("Measured from the whole disks of the machine");
        });

        it.each(["", "none", "0", "-5"])(
            "uses the default budget when the one given is not valid (%j)",
            async budget => {
                mockState({ written: '{"bytes":0,"source":"cgroup"}' });
                readWritten.mockReturnValue({ bytes: 2e9, source: "cgroup" });
                core.getInput.mockReturnValue(budget);
                expect(await finish()).toMatch(/\(1\.0% of the 200 GB\/day budget\)$/);
            }
        );

        it.each(["", "{not json"])(
            "skips when the start of the job was not measured (%j)",
            async state => {
                mockState({ written: state });
                readWritten.mockReturnValue({ bytes: 1e9, source: "cgroup" });
                expect(await finish()).toBeNull();
                expect(core.notice).not.toHaveBeenCalled();
                expect(warn).toHaveBeenCalledWith(
                    expect.stringMatching(/start of the job was not measured/)
                );
            }
        );

        it.each([null, { bytes: 1e9, source: "diskstats" as const }])(
            "skips when the write counter is gone or another one (%j)",
            async after => {
                mockState({ written: '{"bytes":0,"source":"cgroup"}' });
                readWritten.mockReturnValue(after);
                expect(await finish()).toBeNull();
                expect(core.notice).not.toHaveBeenCalled();
                expect(warn).toHaveBeenCalledWith(expect.stringMatching(/no longer the same/));
            }
        );

        it("skips when the write counter went backwards", async () => {
            mockState({ written: '{"bytes":5000,"source":"cgroup"}' });
            readWritten.mockReturnValue({ bytes: 1000, source: "cgroup" });
            expect(await finish()).toBeNull();
            expect(core.notice).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith(expect.stringMatching(/went backwards/));
        });
    });

    describe("run", () => {
        it("measures the start of the job in the main step", async () => {
            mockState({});
            readWritten.mockReturnValue({ bytes: 7000, source: "cgroup" });
            await run();
            expect(core.saveState.mock.calls).toEqual([
                ["isPost", "true"],
                ["written", '{"bytes":7000,"source":"cgroup"}']
            ]);
            expect(core.notice).not.toHaveBeenCalled();
        });

        it("reports the writes of the job in the post step", async () => {
            mockState({ isPost: "true", written: '{"bytes":0,"source":"cgroup"}' });
            readWritten.mockReturnValue({ bytes: 2e9, source: "cgroup" });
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
