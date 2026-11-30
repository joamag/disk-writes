/**
 * Mocks of the functions of the "@actions/core" module that the action uses,
 * replacing the module in the unit tests.
 */

import type * as core from "@actions/core";
import { jest } from "@jest/globals";

export const getInput = jest.fn<typeof core.getInput>();
export const getState = jest.fn<typeof core.getState>();
export const saveState = jest.fn<typeof core.saveState>();
export const notice = jest.fn<typeof core.notice>();
export const debug = jest.fn<typeof core.debug>();
export const summary = {
    addRaw: jest.fn<typeof core.summary.addRaw>(),
    write: jest.fn<typeof core.summary.write>()
};
