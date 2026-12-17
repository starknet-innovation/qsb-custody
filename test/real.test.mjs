import test from "node:test";
import assert from "node:assert/strict";
import { fixture, spend } from "./setup.mjs";
import { krustyCustody, ledgerCustody } from "../dist/index.js";

test("SDK accepts the restored v0 public descriptor and refuses a fabricated solve", async () => {
  const { policy, open, events } = fixture();
  const { descriptor, custody } = await krustyCustody(policy, open);
  const request = spend(descriptor, policy);
  await custody.confirmVault(request.vault);
  await assert.rejects(custody.authorizeWithdrawal(request), /failed (CPU|public) verification/);
  assert.deepEqual(events, []);
  await assert.rejects(custody.confirmVault({ ...request.vault, scriptHex: "51" }), /descriptor/);
  policy.confirmRecovery = async () => false;
  await assert.rejects(custody.confirmVault(request.vault), /Recovery/);
});

test("wrong restoration, incorrect fee, changed funding and helper are refused", async () => {
  const { policy, open, events } = fixture();
  let restore = open;
  const { descriptor, custody } = await krustyCustody(policy, () => restore());
  for (const edit of [r => r.solved.manifest.fee = "1001", r => r.vault.funding.txid = "00".repeat(32),
    r => r.solved.manifest.helper = r.vault.funding]) {
    const r = spend(descriptor, policy);
    edit(r);
    await assert.rejects(custody.authorizeWithdrawal(r), /Manifest|single-input/);
  }
  restore = fixture().open;
  await assert.rejects(custody.confirmVault(spend(descriptor, policy).vault), /descriptor/);
  assert.deepEqual(events, []);
});

test("Ledger refuses unknown device history before menu export", async () => {
  const app = { getScript: async () => new Uint8Array(), getVault: async () => ({ status: "unknown" }) };
  const host = { commitmentsFromScript: () => [], commitmentRoot: () => new Uint8Array() };
  await assert.rejects(ledgerCustody(fixture().policy, app, host, 0), /unsafe record/);
});
