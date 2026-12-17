import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { Script } from "@scure/btc-signer";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha } from "./adapter.js";
export type Material = {
  script: string; scriptSha256: string; commitments: string[];
  menus: { r: string; recoveryPoints: string[][] }[];
};
import type { VaultDescriptor } from "@starknet-innovation/qsb-sdk";

export function descriptor(material: Material, version: "v0" | "v1"): VaultDescriptor {
  const { script, scriptSha256, menus, commitments } = material;
  const ops = Script.decode(hex.decode(script));
  const table = ops.filter((op): op is Uint8Array => op instanceof Uint8Array && op.length === 9);
  assert.equal(table.length, 109);
  assert.equal(sha(hex.decode(script)), scriptSha256);
  const step = version === "v1" ? 2 : 3;
  const start = ops.indexOf(table[0]);
  const round_table = table.map((sig, i) => {
    const pos = start + step * i;
    assert.equal(ops[pos], sig);
    if (version === "v0") assert.equal(ops[pos + 1], 1);
    assert.equal(hex.encode(ops[pos + step - 1] as Uint8Array), commitments[i]);
    return hex.encode(sig);
  });
  const stages = menus.map(({ r, recoveryPoints }) => ({
    menu: {
      r_inv: secp256k1.Point.Fn.inv(BigInt("0x" + r)).toString(),
      variants: recoveryPoints.map((points, index) => ({ add_n: index >= 2, odd: index % 2 === 1, points })),
    },
  }));
  const state = { config: "PQB", ...(version === "v1" ? { version } : {}), full_script_hex: script, round_table, stages };
  return { config: "PQB", scriptHex: script, scriptHash: scriptSha256, publicStateJson: JSON.stringify(state) };
}
