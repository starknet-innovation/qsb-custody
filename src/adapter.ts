import { createHash } from "node:crypto";
import { hex } from "@scure/base";
import { Address, OutScript, Transaction } from "@scure/btc-signer";
import { publicRuntime, type AuthorizationStore, type ExternalCustody, type VaultDescriptor,
  type WithdrawalSigningRequest } from "@starknet-innovation/qsb-sdk";

export interface ChainReader {
  network(): Promise<string>;
  unspentOutput(txid: string, vout: number): Promise<{
    confirmations: number; coinbase: boolean; script: Uint8Array; amount: bigint;
  } | null>;
}

export type Review = Readonly<{
  vaultId: string; jobId: string; scriptHash: string; txid: string; vout: number;
  amount: bigint; destination: string; payout: bigint; fee: bigint; transaction: string;
}>;

export interface Policy {
  store: AuthorizationStore;
  chain: ChainReader;
  confirmRecovery(descriptor: Readonly<VaultDescriptor>): Promise<boolean>;
  approve(review: Review): Promise<boolean>;
}

export interface Adapter {
  readonly descriptor: Readonly<VaultDescriptor>;
  readonly custody: ExternalCustody;
}

export type Checked = {
  request: WithdrawalSigningRequest;
  picks: [number, number, number];
  claimDigest(digest: string): Promise<void>;
};
type Backend = {
  check(unfunded: boolean): Promise<void>;
  sign(input: Checked): Promise<string>;
};

export function requireThat(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

export const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function match(a: VaultDescriptor, b: VaultDescriptor) {
  requireThat(a.config === "PQB" && b.config === "PQB" && a.scriptHex === b.scriptHex &&
    a.scriptHash === b.scriptHash && a.publicStateJson === b.publicStateJson, "Different PQB descriptor");
}

export function adapter(fields: VaultDescriptor, policy: Policy, backend: Backend): Adapter {
  const descriptor = Object.freeze({ ...fields });
  const { store, chain } = policy;
  const key = "qsb-custody:mainnet:" + descriptor.scriptHash;
  const runtime = publicRuntime();

  const confirmVault: ExternalCustody["confirmVault"] = async input => {
    const vault = structuredClone(input);
    requireThat(vault.network === "mainnet", "Wrong vault network");
    match(descriptor, vault);
    await runtime.validate(vault);
    await backend.check(!vault.funding);
    requireThat(await policy.confirmRecovery(descriptor) === true, "Recovery not confirmed");
  };

  const authorizeWithdrawal: ExternalCustody["authorizeWithdrawal"] = async input => {
    const request = structuredClone(input);
    const { vault, solved, transaction, fundingPreviousTxHex } = request;
    const { manifest: m, solution } = solved;
    requireThat(request.format === "qsb-external-signing-request-v1" &&
      solved.format === "qsb-coordinator-public-solved-result-v1" && solved.network === "mainnet" &&
      solved.vaultId === vault.id && m.vaultId === vault.id && m.idempotencyKey === solved.jobId &&
      m.costAccepted === true && m.helper === undefined && request.helperPreviousTxHex === undefined, "Expected a single-input mainnet PQB withdrawal");
    await confirmVault(vault);
    const { txid, vout, value } = m.funding;
    requireThat(solved.manifestHash === sha(JSON.stringify(m)) &&
      vault.funding?.txid === txid && vault.funding.vout === vout && vault.funding.value === value,
      "Manifest or vault funding mismatch");
    const prev = Transaction.fromRaw(hex.decode(fundingPreviousTxHex), { allowUnknownOutputs: true, allowUnknownInputs: true });
    const output = prev.getOutput(vout);
    const amount = BigInt(value), fee = BigInt(m.fee), payout = BigInt(m.outputValue);
    requireThat(prev.id === txid && vout === 0 && output.amount === amount &&
      hex.encode(output.script!) === descriptor.scriptHex, "Wrong funding outpoint");
    requireThat(fee > 0n && payout > 0n && payout + fee === amount &&
      hex.encode(OutScript.encode(Address().decode(m.destination)!)) === m.outputScript, "Wrong payout or fee");
    const plan = await runtime.prepare(vault, m, solution);
    requireThat(plan.transaction === transaction && JSON.stringify(plan.selection) === JSON.stringify(request.selection),
      "Unexpected transaction or selections");
    const template = Transaction.fromRaw(hex.decode(transaction));
    const vin = template.getInput(0), target = template.getOutput(0);
    requireThat(template.inputsLength === 1 && template.outputsLength === 1 &&
      hex.encode(vin.txid!) === txid && vin.index === vout && !vin.finalScriptSig?.length &&
      !vin.finalScriptWitness?.length && target.amount === payout && hex.encode(target.script!) === m.outputScript,
      "Transaction does not spend the approved outpoint to the reviewed destination");
    const hits = solution.pqb!;
    const picks = [hits.pinning, hits.round0!, hits.round1!].map(hit => Number(hit.split(" ").at(-4))) as Checked["picks"];
    const review = Object.freeze({ vaultId: vault.id, jobId: solved.jobId, scriptHash: descriptor.scriptHash,
      txid, vout, amount, destination: m.destination, payout, fee, transaction });
    requireThat(await policy.approve(review) === true, "Withdrawal declined");
    const binding = sha(JSON.stringify([solved.manifestHash, transaction, solution.round1, solution.round2,
      hits.pinning, hits.round0, hits.round1]));
    await store.claim(key + ":intent", binding);
    const raw = await backend.sign({ request, picks, async claimDigest(digest) {
      requireThat(/^[a-f0-9]{64}$/.test(digest), "Invalid disclosure digest");
      await store.claim(key + ":digest", digest);
      requireThat(await chain.network() === "main", "Wrong chain");
      const live = await chain.unspentOutput(txid, vout);
      requireThat(live && typeof live.coinbase === "boolean" && Number.isSafeInteger(live.confirmations) &&
        live.confirmations >= (live.coinbase ? 100 : 1) && live.amount === amount &&
        hex.encode(live.script) === descriptor.scriptHex, "Funding is not confirmed and unspent");
    } });
    await runtime.verify(vault, m, solution, raw);
    await store.claim(key + ":result", sha(raw));
    return raw;
  };
  return { descriptor, custody: { confirmVault, authorizeWithdrawal } };
}
