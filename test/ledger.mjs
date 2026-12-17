import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { Script, Transaction } from "@scure/btc-signer";
import { hex } from "@scure/base";
import { fixture, spend } from "./setup.mjs";
import { simulate } from "./flow.mjs";

const client = pathToFileURL(resolve(process.env.LEDGER_JS) + "/");
const host = await import(new URL("src/index.ts", client));
const ref = await import(new URL("test/reference.ts", client));
const state = simulate();
const { ledgerCustody } = await import("../dist/index.js");

test("v1 device double with the real Ledger host script, digest and disclosure verifier", async () => {
  const { policy, events } = fixture();
  const seed = randomBytes(32);
  const commitments = ref.commitments(seed);
  const script = host.vaultScript(commitments);
  const record = { root: host.commitmentRoot(commitments), scriptHash: host.scriptHash(script), status: "allocated", funded: true };
  const app = {
    getVault: async () => record,
    getScript: async () => script,
    authorizeMenuPoints: async () => {},
    getMenuR: async (_, stage) => ref.menuR(seed, stage),
    async getMenuPoints(_, stage, variant) {
      return ref.menu(seed, stage).map(({ sig }) =>
        secp256k1.Signature.fromBytes(sig.slice(0, -1), "der").addRecoveryBit(variant)
          .recoverPublicKey(new Uint8Array(32)).toBytes(true));
    },
    async withdraw(index, input, cs, chain) {
      assert.equal(index, 7);
      assert.equal(chain, policy.chain);
      assert.equal(events.at(-1), "digest");
      assert.deepEqual(cs, commitments);
      const prevTxid = hex.decode(host.txidOf(input.prevTx)).reverse();
      const transaction = host.withdrawalTx({ ...input, prevTxid });
      const digest = host.disclosureDigest(input, host.scriptHash(transaction));
      const response = {
        round0Preimages: input.round0.map(j => ref.hors(seed, j).s),
        round1Preimages: input.round1.map(j => ref.hors(seed, j).w),
        menuSignatures: input.picks.map((j, i) => ref.menu(seed, i)[j].sig),
        cosignature: ref.cosign(seed, host.legacySighashAll(transaction, script)),
        Q: ref.cosignKey(seed).Q,
      };
      host.verifyDisclosure(cs, input, transaction, response);
      return { transaction, digest, ...response };
    },
  };
  const { descriptor, custody } = await ledgerCustody(policy, app, host, 7);
  const request = state.plan = spend(descriptor, policy);
  assert.equal(JSON.parse(descriptor.publicStateJson).version, "v1");
  await assert.rejects(custody.confirmVault({ ...request.vault, funding: undefined }), /already used/);
  const raw = await custody.authorizeWithdrawal(request);
  const tx = Transaction.fromRaw(hex.decode(raw), { allowUnknownInputs: true });
  assert.equal(Script.decode(tx.getInput(0).finalScriptSig).length, 62);
  record.status = "exposed";
  assert.equal(await custody.authorizeWithdrawal(request), raw);
  record.status = "retired";
  await assert.rejects(custody.authorizeWithdrawal(request), /unsafe record/);
});
