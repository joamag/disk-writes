import * as core from "@actions/core";
import { readWritten, type Written } from "./counters.js";
import { DEFAULT_BUDGET_GB, describeWrites } from "./report.js";

/**
 * Measures the start of the job, saving the write counter in the state of
 * the action, for its post step.
 *
 * @returns The write counter saved, or null when there is none.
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
 * Shows the writes of the job as a notice of the run, an output of the step
 * and a line of the job summary, keeping going when the summary can not be
 * written.
 *
 * @param message The description of the writes of the job.
 * @param bytes The bytes written by the job.
 */
export async function publishWrites(message: string, bytes: number): Promise<void> {
    core.notice(message, { title: "Disk writes" });
    core.setOutput("bytes", bytes);
    try {
        await core.summary.addRaw(`💾 ${message}`, true).write();
    } catch (error) {
        console.warn(`Skipping the job summary (${(error as Error).message})`);
    }
}

/**
 * Reports what the job wrote since its start, skipping when the start was
 * not measured or the write counter is no longer the same one.
 *
 * @returns The description of the writes of the job, or null when skipped.
 */
export async function finish(): Promise<string | null> {
    let before: Written | null;
    try {
        before = JSON.parse(core.getState("written") || "null") as Written | null;
    } catch {
        before = null;
    }
    if (before === null) {
        console.warn("Skipping the disk writes, the start of the job was not measured");
        return null;
    }
    const after = readWritten();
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
    const budget = Number(core.getInput("budget-gb"));
    const bytes = after.bytes - before.bytes;
    const message = describeWrites(bytes, budget > 0 ? budget : DEFAULT_BUDGET_GB);
    await publishWrites(message, bytes);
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
