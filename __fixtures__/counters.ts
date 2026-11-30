/**
 * Mock of the reading of the write counters, src/counters.ts, so that the unit
 * tests of the main and post steps set the measurements themselves.
 */

import { jest } from "@jest/globals";

export const readWritten = jest.fn<typeof import("../src/counters.js").readWritten>();
