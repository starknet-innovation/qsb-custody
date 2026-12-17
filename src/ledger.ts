import { hex } from "@scure/base";
import { Script } from "@scure/btc-signer";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { adapter, requireThat, sha, type Adapter, type ChainReader, type Policy } from "./adapter.js";
import { descriptor, type Material } from "./descriptor.js";
import { witness } from "./witness.js";

type Selection = { round0: number[]; round1: number[]; picks: [number, number, number] };
type DeviceSpend = Selection & {
  prevTx: Uint8Array; vout: number; version: number; sequence: number; lockTime: number;
  outputs: { amount: bigint; script: Uint8Array }[];
};
type Response = {
  transaction: Uint8Array; digest: Uint8Array; Q: Uint8Array; cosignature: Uint8Array;
  round0Preimages: Uint8Array[]; round1Preimages: Uint8Array[]; menuSignatures: Uint8Array[];
};

/** Structural subset of the QSB Ledger host client. Pass the actual PqbApp and host module. */
export interface LedgerApp {
  getVault(v: number): Promise<{ root: Uint8Array; scriptHash: Uint8Array; status: string; funded: boolean }>;
  getScript(v: number): Promise<Uint8Array>;
  authorizeMenuPoints(v: number): Promise<void>;
  getMenuR(v: number, stage: 0 | 1 | 2): Promise<bigint>;
  getMenuPoints(v: number, stage: 0 | 1 | 2, variant: number): Promise<Uint8Array[]>;
  withdraw(v: number, request: DeviceSpend, commitments: Uint8Array[], chain: ChainReader): Promise<Response>;
}

export interface LedgerHost {
  commitmentsFromScript(script: Uint8Array): Uint8Array[];
  commitmentRoot(commitments: Uint8Array[]): Uint8Array;
  disclosureDigest(selection: Selection, binding: Uint8Array): Uint8Array;
  legacySighashAll(transaction: Uint8Array, scriptCode: Uint8Array): Uint8Array;
}

const encode = (a: Uint8Array) => hex.encode(a);

/** Only canonical v1 templates accepted by commitmentsFromScript reach this function. */
function stageHashes(host: LedgerHost, tx: Uint8Array, script: Uint8Array, rows: number[][]) {
  const tokens = Script.decode(script);
  requireThat(encode(Script.encode(tokens)) === encode(script), "Script did not round-trip");
  const table = tokens.filter(op => op instanceof Uint8Array && op.length === 9);
  return [[], ...rows].map(row => {
    const remove = new Set(row.map(slot => table[slot]));
    const code = Script.encode(tokens.filter(op => !remove.has(op)));
    requireThat(code.length === script.length - 10 * row.length, "Unexpected signature deletion");
    return encode(host.legacySighashAll(tx, code));
  });
}

/** Bind an already allocated device vault. Never allocate a replacement on a retry. */
export async function ledgerCustody(policy: Policy, app: LedgerApp, host: LedgerHost, index: number): Promise<Adapter> {
  const script = Uint8Array.from(await app.getScript(index));
  const commitments = host.commitmentsFromScript(script);
  const root = encode(host.commitmentRoot(commitments));
  const scriptSha256 = sha(script);
  async function check(unfunded = false) {
    const record = await app.getVault(index);
    if (unfunded) requireThat(record.status === "allocated" && record.funded === false, "Device vault already used");
    requireThat(["allocated", "exposed"].includes(record.status) &&
      encode(record.scriptHash) === scriptSha256 && encode(record.root) === root, "Wrong device vault or unsafe record");
  }
  await check();
  await app.authorizeMenuPoints(index);
  const menus: Material["menus"] = [];
  for (const stage of [0, 1, 2] as const) {
    const r = await app.getMenuR(index, stage);
    requireThat(r === (stage ? 129n : 1n), "Wrong v1 menu parameter");
    const recoveryPoints = [];
    for (let variant = 0; variant < (stage ? 4 : 2); variant++) {
      const row = await app.getMenuPoints(index, stage, variant);
      requireThat(row.length === (stage ? 16 : 12), "Wrong menu width");
      recoveryPoints.push(row.map(point => secp256k1.Point.fromBytes(point).toHex(false)));
    }
    menus.push({ r: r.toString(16), recoveryPoints });
  }
  await check();
  const fields = descriptor({ script: encode(script), scriptSha256, menus,
    commitments: commitments.slice(0, 109).map(encode) }, "v1");
  return adapter(fields, policy, {
    check,
    async sign({ request, picks, claimDigest }) {
      const { transaction, solved: { manifest, solution } } = request;
      const tx = hex.decode(transaction);
      const selection = { round0: solution.round1, round1: solution.round2, picks };
      const digest = encode(host.disclosureDigest(selection, hex.decode(sha(tx))));
      const stageSighashes = stageHashes(host, tx, script, request.selection);
      await claimDigest(digest);
      await check();
      const result = await app.withdraw(index, {
        ...selection, prevTx: hex.decode(request.fundingPreviousTxHex), vout: manifest.funding.vout,
        version: 1, sequence: solution.sequence, lockTime: solution.locktime,
        outputs: [{ amount: BigInt(manifest.outputValue), script: hex.decode(manifest.outputScript) }],
      }, commitments.map(c => Uint8Array.from(c)), policy.chain);
      requireThat(encode(result.transaction) === transaction && encode(result.digest) === digest,
        "Device authorized another transaction");
      return witness({ transaction, publicStateJson: fields.publicStateJson, solution }, { stageSighashes }, {
        round0: result.round0Preimages.map(encode), round1: result.round1Preimages.map(encode),
        menus: result.menuSignatures.map(encode), cosignature: encode(result.cosignature),
      }, encode(result.Q));
    },
  });
}
