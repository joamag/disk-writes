/**
 * Unit tests for the description of the writes, src/report.ts
 */

import { describeWrites, formatBytes } from "../src/report.js";

describe("formatBytes", () => {
    it("uses megabytes below a gigabyte", () => {
        expect(formatBytes(0)).toBe("0 MB");
        expect(formatBytes(449_600_000)).toBe("450 MB");
        expect(formatBytes(999_000_000)).toBe("999 MB");
    });

    it("uses gigabytes from a gigabyte", () => {
        expect(formatBytes(1e9)).toBe("1.0 GB");
        expect(formatBytes(3_240_000_000)).toBe("3.2 GB");
    });
});

describe("describeWrites", () => {
    it("compares the writes with the daily budget", () => {
        expect(describeWrites(3_200_000_000, 200)).toBe(
            "This job wrote 3.2 GB to the runner's disk (1.6% of the 200 GB/day budget)"
        );
    });

    it("uses the default budget of 200 GB a day", () => {
        expect(describeWrites(450_000_000)).toBe(
            "This job wrote 450 MB to the runner's disk (0.2% of the 200 GB/day budget)"
        );
    });
});
