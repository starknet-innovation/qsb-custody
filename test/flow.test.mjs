import test from "node:test";
import assert from "node:assert/strict";
import { fixture, spend } from "./setup.mjs";
import { simulate } from "./flow.mjs";

const state = simulate();
const { krustyCustody } = await import("../dist/index.js");

test("software persists the exact digest before disclosure and repeats identical bytes", async () => {
  const { policy, open, events } = fixture();
  const { descriptor, custody } = await krustyCustody(policy, open);
  const req = state.plan = spend(descriptor, policy);
  const raw = await custody.authorizeWithdrawal(req);
  assert.deepEqual(events, ["intent", "digest", "disclose", "result"]);
  const restored = await krustyCustody(policy, open);
  assert.equal(await restored.custody.authorizeWithdrawal(req), raw);
  const changed = state.plan = spend(descriptor, policy);
  await assert.rejects(restored.custody.authorizeWithdrawal(changed), /Conflict/);
  assert.equal(events.filter(x => x === "disclose").length, 2);
});

test("approval, chain, journal and witness failures stop the flow", async () => {
  const { policy, open, events } = fixture();
  const { descriptor, custody } = await krustyCustody(policy, open);
  const req = state.plan = spend(descriptor, policy);
  const sign = () => custody.authorizeWithdrawal(req);
  policy.approve = async () => false;
  await assert.rejects(sign(), /declined/);
  assert.deepEqual(events, []);
  policy.approve = async () => true;
  const live = policy.chain.unspentOutput;
  policy.chain.unspentOutput = async () => null;
  await assert.rejects(sign(), /unspent/);
  policy.chain.unspentOutput = live;
  const claim = policy.store.claim;
  policy.store.claim = async (k, v) => {
    if (k.endsWith(":digest")) throw new Error("Journal unavailable");
    await claim(k, v);
  };
  await assert.rejects(sign(), /Journal/);
  assert(!events.includes("disclose"));
  policy.store.claim = claim;
  state.refuseWitness = true;
  await assert.rejects(sign(), /Bad witness/);
  assert(!events.includes("result"));
});
