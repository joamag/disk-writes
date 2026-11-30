import type * as core from "@actions/core";
import { jest } from "@jest/globals";

export const getInput = jest.fn<typeof core.getInput>();
export const getState = jest.fn<typeof core.getState>();
export const saveState = jest.fn<typeof core.saveState>();
export const notice = jest.fn<typeof core.notice>();
export const setOutput = jest.fn<typeof core.setOutput>();
export const summary = {
    addRaw: jest.fn<typeof core.summary.addRaw>(),
    write: jest.fn<typeof core.summary.write>()
};
