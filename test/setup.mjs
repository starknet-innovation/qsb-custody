import { readFileSync } from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Transaction, p2wpkh } from "@scure/btc-signer";
import { hex } from "@scure/base";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { WasmPqbVault, generateMnemonic, initSync } from "@starknetfoundation/krusty-kms-wasm";

initSync({ module: readFileSync(new URL("krusty_kms_wasm_bg.wasm", import.meta.resolve("@starknetfoundation/krusty-kms-wasm"))) });
const hash = data => createHash("sha256").update(data).digest("hex");

export function fixture() {
  const words = generateMnemonic(24);
  const claims = new Map(), events = [];
  const policy = {
    store: {
      async get(k) { return claims.get(k); },
      async claim(k, v) {
        if (claims.has(k) && claims.get(k) !== v) throw new Error("Conflict");
        claims.set(k, v);
        events.push(k.split(":").at(-1));
      },
    },
    chain: { network: async () => "main", unspentOutput: async () => null },
    confirmRecovery: async () => true,
    approve: async () => true,
  };
  async function open() {
    const owner = WasmPqbVault.fromMnemonic(words, 0, "main");
    const authorize = owner.authorize.bind(owner);
    owner.authorize = handle => { events.push("disclose"); return authorize(handle); };
    return owner;
  }
  return { policy, claims, events, open };
}

export function spend(fields, policy) {
  const prev = new Transaction({ allowUnknownOutputs: true });
  const script = hex.decode(fields.scriptHex);
  prev.addInput({ txid: randomBytes(32), index: 0 });
  prev.addOutput({ script, amount: 200000n });
  const funding = { txid: prev.id, vout: 0, value: "200000" };
  policy.chain.unspentOutput = async () => ({ script, amount: 200000n, confirmations: 1, coinbase: false });
  const vault = { ...fields, network: "mainnet", id: randomUUID(), funding };
  const payment = p2wpkh(secp256k1.getPublicKey(secp256k1.utils.randomSecretKey()));
  const m = { vaultId: vault.id, funding, destination: payment.address, outputScript: hex.encode(payment.script),
    outputValue: "199000", fee: "1000", idempotencyKey: randomUUID(), costAccepted: true };
  const solution = {
    sequence: 2147483648, locktime: 500000000, round1: [1,5,12,22,45,46,74,107], round2: [0,2,6,9,23,49,80,81,108],
    pqb: { pinning: "2147483648 500000000 3 0 0 1", round0: "1,5,12,22,45,46,74,107 4 1 1 1",
      round1: "0,1,4,7,19,43,73,74,100 5 0 0 1" },
  };
  const tx = new Transaction({ version: 1, lockTime: solution.locktime });
  tx.addInput({ txid: prev.id, index: 0, sequence: solution.sequence });
  tx.addOutputAddress(m.destination, 199000n);
  return { format: "qsb-external-signing-request-v1", vault, fundingPreviousTxHex: hex.encode(prev.toBytes(true, false)),
    transaction: hex.encode(tx.toBytes(true, false)), selection: [solution.round1, solution.round2],
    solved: { format: "qsb-coordinator-public-solved-result-v1", vaultId: vault.id, network: "mainnet",
      jobId: m.idempotencyKey, manifest: m, manifestHash: hash(JSON.stringify(m)), solution } };
}
