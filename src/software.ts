import { adapter, match, type Adapter, type Policy } from "./adapter.js";
import { descriptor, type Material } from "./descriptor.js";
import { witness, type Disclosure, type Info } from "./witness.js";

type Handle = { info(): Info & { digest: string }; free(): void };
export interface KrustyVault {
  publicMaterial(): Material & { cosigPublicKey: string };
  prepareDisclosure(tx: string, input: number, hash: string, first: number[], second: number[], picks: number[]): Handle;
  authorize(request: Handle): Disclosure;
  free(): void;
}

/** open() restores the same vault from the caller's backup. Each handle is consumed. */
export async function krustyCustody(policy: Policy, open: () => Promise<KrustyVault>): Promise<Adapter> {
  const read = (owner: KrustyVault) => descriptor(owner.publicMaterial(), "v0");
  async function restore() {
    const owner = await open();
    try { return read(owner); } finally { owner.free(); }
  }
  const fields = await restore();
  return adapter(fields, policy, {
    async check() {
      match(fields, await restore());
    },
    async sign({ request, picks, claimDigest }) {
      const owner = await open();
      try {
        match(fields, read(owner));
        const { transaction, solved: { solution } } = request;
        const handle = owner.prepareDisclosure(transaction, 0, fields.scriptHash, solution.round1, solution.round2, picks);
        try {
          const info = handle.info();
          await claimDigest(info.digest);
          const input = { transaction, publicStateJson: fields.publicStateJson, solution };
          return witness(input, info, owner.authorize(handle), owner.publicMaterial().cosigPublicKey);
        } finally { handle.free(); }
      } finally { owner.free(); }
    },
  });
}
