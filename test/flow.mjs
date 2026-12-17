import { mock } from "node:test";
import { publicRuntime } from "@starknet-innovation/qsb-sdk";

// Only this test process substitutes the unpaid puzzle and witness checks.
// The package offers no option for replacing the SDK verifier.
export function simulate() {
  const state = { plan: null, refuseWitness: false };
  mock.module("@starknet-innovation/qsb-sdk", { namedExports: { publicRuntime: () => ({
    ...publicRuntime(),
    prepare: async () => ({ transaction: state.plan.transaction, selection: state.plan.selection }),
    verify: async () => { if (state.refuseWitness) throw new Error("Bad witness"); },
  }) } });
  return state;
}
