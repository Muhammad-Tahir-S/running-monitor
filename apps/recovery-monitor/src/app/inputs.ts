// In-app inputs (profile corrections, effort ratings): stored on this device (IndexedDB) and, when signed in, in the
// account (table user_inputs). They apply at the next analysis, because the raw export is not kept (METHOD §10).
import { createContext, useContext } from 'react';
import type { UserInputs } from '../engine/analyze';

export interface InputsApi {
  inputs: UserInputs;
  setProfile: (p: UserInputs['profile']) => Promise<void>;
  rate: (start: string, effort: number) => Promise<void>;
}

export const InputsContext = createContext<InputsApi | null>(null);
export const useInputs = () => useContext(InputsContext);

/** The rating saved in the app for a workout start (ISO, to the minute), if any. */
export function appRating(inputs: UserInputs | undefined, startEpochS: number): number | undefined {
  const m = Math.floor((startEpochS * 1000) / 60000);
  return inputs?.efforts?.find((e) => Math.floor(Date.parse(e.start) / 60000) === m)?.effort;
}

/** Adds or replaces the rating for one workout start. */
export function withRating(inputs: UserInputs, start: string, effort: number): UserInputs {
  const m = Math.floor(Date.parse(start) / 60000);
  const efforts = (inputs.efforts ?? []).filter((e) => Math.floor(Date.parse(e.start) / 60000) !== m);
  return { ...inputs, efforts: [...efforts, { start, effort }].sort((a, b) => a.start.localeCompare(b.start)) };
}
