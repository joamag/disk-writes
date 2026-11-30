/**
 * Describes the writes of a job, formatting the bytes and comparing them with
 * the daily budget of disk writes of the runners.
 */

/**
 * The daily budget of disk writes of the runners, in GB, used when none
 * (or an invalid one) is given.
 */
export const DEFAULT_BUDGET_GB = 200;

/**
 * Formats a number of bytes, in megabytes below a gigabyte.
 *
 * @param bytes The number of bytes.
 * @returns The bytes formatted (eg: 450 MB or 3.2 GB).
 */
export function formatBytes(bytes: number): string {
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
    return `${Math.round(bytes / 1e6)} MB`;
}

/**
 * Describes the writes of a job, compared with the daily budget of writes.
 *
 * @param bytes The bytes written by the job.
 * @param budgetGb The daily budget of disk writes, in GB.
 * @returns The description of the writes of the job.
 */
export function describeWrites(bytes: number, budgetGb = DEFAULT_BUDGET_GB): string {
    const share = ((bytes / 1e9 / budgetGb) * 100).toFixed(1);
    return `This job wrote ${formatBytes(bytes)} to the runner's disk (${share}% of the ${budgetGb} GB/day budget)`;
}
