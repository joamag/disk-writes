/**
 * The main logic of the action: the main step saves the write counters at the
 * start of the job, and the post step measures the writes since then and
 * reports them in a notice and in the job summary.
 */

import * as core from "@actions/core";
import { readWritten, type Written } from "./counters.js";
import { DEFAULT_BUDGET_GB, describeWrites } from "./report.js";

/**
 * The writes of the job, and the devices whose counter went backwards
 * (eg: a restart), which are left out of them.
 */
export type Measured = {
    bytes: number;
    backwards: string[];
};

/**
 * Measures the start of the job, saving the write counters in the state of
 * the action, for its post step.
 *
 * @returns The write counters saved, or null when there are none.
 */
export function start(): Written | null {
    const written = readWritten();
    if (written === null) {
        console.warn("Skipping the disk writes, there is no write counter on this platform");
        return null;
    }
    core.saveState("written", JSON.stringify(written));
    return written;
}

/**
 * Reads the write counters saved at the start of the job.
 *
 * @returns The write counters saved, or null when they are not valid.
 */
export function readStart(): Written | null {
    try {
        const before = JSON.parse(core.getState("written") || "null") as Written | null;
        return typeof before?.devices === "object" && before.devices !== null ? before : null;
    } catch {
        return null;
    }
}

/**
 * Measures what the job wrote between two readings of the same counter,
 * from the writes of each device (a device not seen at the start having
 * written all of its counter during the job, and one no longer seen being
 * left out), plus the bytes still waiting to be written that the job added.
 *
 * The cgroup of a job counts the same write once for each of the devices
 * stacked on each other (eg: dm-0 on vda), so its writes are the ones of
 * its device that wrote the most, while the whole disks of a machine are
 * not stacked, so their writes are summed.
 *
 * @param before The write counters at the start of the job.
 * @param after The write counters at the end of the job.
 * @returns The bytes written by the job and the devices left out.
 */
export function measureWrites(before: Written, after: Written): Measured {
    const deltas: number[] = [];
    const backwards: string[] = [];
    for (const [device, bytes] of Object.entries(after.devices)) {
        const delta = bytes - (before.devices[device] ?? 0);
        if (delta < 0) backwards.push(device);
        else deltas.push(delta);
    }
    const written =
        after.source === "cgroup"
            ? Math.max(0, ...deltas)
            : deltas.reduce((total, delta) => total + delta, 0);
    const pending =
        before.pending !== null && after.pending !== null ? after.pending - before.pending : 0;
    return { bytes: Math.max(0, written + pending), backwards };
}

/**
 * Shows the writes of the job as a notice of the run and a line of the job
 * summary, keeping going when the summary can not be written.
 *
 * @param message The description of the writes of the job.
 */
export async function publishWrites(message: string): Promise<void> {
    core.notice(message, { title: "Disk writes" });
    try {
        await core.summary.addRaw(`💾 ${message}`, true).write();
    } catch (error) {
        console.warn(`Skipping the job summary (${(error as Error).message})`);
    }
}

/**
 * Reports what the job wrote since its start, skipping when the start was
 * not measured, the write counter is no longer the same one, or all of its
 * devices went backwards.
 *
 * @returns The description of the writes of the job, or null when skipped.
 */
export async function finish(): Promise<string | null> {
    const before = readStart();
    if (before === null) {
        console.warn("Skipping the disk writes, the start of the job was not measured");
        return null;
    }
    const after = readWritten();
    if (after === null || after.source !== before.source) {
        console.warn("Skipping the disk writes, the write counter is no longer the same");
        return null;
    }
    const { bytes, backwards } = measureWrites(before, after);
    if (backwards.length && backwards.length === Object.keys(after.devices).length) {
        console.warn("Skipping the disk writes, the write counter went backwards (eg: a restart)");
        return null;
    }
    for (const device of backwards) {
        console.warn(`Skipping the writes of ${device}, its counter went backwards (eg: a restart)`);
    }
    if (before.pending === null || after.pending === null) {
        core.debug("Skipping the pending writes, their counter can not be read");
    }
    console.log(
        `Measured from ${after.source === "cgroup" ? "the cgroup of the job" : "the whole disks of the machine"}`
    );
    const budget = Number(core.getInput("budget-gb"));
    const message = describeWrites(
        bytes,
        Number.isFinite(budget) && budget > 0 ? budget : DEFAULT_BUDGET_GB
    );
    await publishWrites(message);
    return message;
}

/**
 * The main function for the action, run as the main step, measuring the
 * start of the job, and as the post step, reporting what the job wrote
 * since, never failing the job, as the report is only informative.
 *
 * @returns Resolves when the action is complete.
 */
export async function run(): Promise<void> {
    try {
        if (core.getState("isPost") === "true") {
            await finish();
        } else {
            core.saveState("isPost", "true");
            start();
        }
    } catch (error) {
        console.warn(`Failed to report the disk writes (${(error as Error).message})`);
    }
}
