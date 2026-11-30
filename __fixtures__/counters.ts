import { jest } from "@jest/globals";

export const readWritten = jest.fn<typeof import("../src/counters.js").readWritten>();
