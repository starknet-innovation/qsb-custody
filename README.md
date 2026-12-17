# QSB custody adapter

Optional, MIT-licensed TypeScript package for custodians adding PQB vault authorization. Research prerelease for Node.js 22.13+. **Unaudited. Do not use for real funds.**

| Your custody system | What to install |
| --- | --- |
| Already generates PQB descriptors, verifies recoverability and returns authorized transactions | [QSB SDK](https://github.com/starknet-innovation/qsb-app/tree/sdk-v0.1.0-rc.1/sdk) alone. Implement its `ExternalCustody` interface directly. |
| Software custody with Krusty | This adapter and `@starknetfoundation/krusty-kms-wasm@4.2.0` for construction v0 |
| Hardware custody with the QSB Ledger app | This adapter and the [Ledger host client](https://github.com/starknet-innovation/app-qsb/tree/d9eaec11117470ba0e9c23ca2a82f9414d088ca2/clients/js) for construction v1 |

The adapter installs the public SDK automatically. Neither the SDK nor the adapter installs Krusty or a hardware driver as a runtime dependency. Your application selects the backend. A conventional ECDSA signer alone cannot perform PQB disclosures.

## Install

```sh
npm install https://github.com/starknet-innovation/qsb-custody/releases/download/v0.1.0-rc.1/starknet-innovation-qsb-custody-0.1.0-rc.1.tgz
export QSB_NETWORK=mainnet
```

Set the network before importing. If you also import the SDK directly, declare the [same public SDK tarball](https://github.com/starknet-innovation/qsb-app/releases/download/sdk-v0.1.0-rc.1/starknet-innovation-qsb-sdk-0.1.0-rc.1.tgz) in your application dependencies. See the [standalone runnable demo](https://github.com/starknet-innovation/qsb-sdk-demo).

## Choose a backend

Both factories return `{ descriptor, custody }` for one vault. The following snippets show the integration points. Supply your own store, chain reader, recovery verification and review system.

```ts
import { krustyCustody, ledgerCustody, type Policy } from "@starknet-innovation/qsb-custody";

const policy: Policy = {
  store: custodyJournal,
  chain: trustedMainnetReader,
  confirmRecovery: descriptor => backupManager.verify(descriptor),
  approve: review => approvalSystem.confirmExactSpend(review),
};
```

### Software

Install `npm install @starknetfoundation/krusty-kms-wasm@4.2.0` and initialize the WASM module once in the custody process.

```ts
import { readFileSync } from "node:fs";
import { initSync, WasmPqbVault } from "@starknetfoundation/krusty-kms-wasm";

const url = new URL("krusty_kms_wasm_bg.wasm", import.meta.resolve("@starknetfoundation/krusty-kms-wasm"));
initSync({ module: readFileSync(url) });
const adapter = await krustyCustody(policy, async () => {
  const child = await backupManager.unlockChildMnemonic(vaultId);
  return WasmPqbVault.fromChildMnemonic(child, "main");
});
```

The opener must restore a fresh handle for the **same** vault each time. The adapter frees it. Use the 24-word BIP85 child with `fromChildMnemonic`, or use `fromMnemonic` with the original root, index and passphrase. Keep every seed and recovery factor inside your custody boundary. This package provides neither seed storage nor HSM isolation. JavaScript strings cannot be reliably zeroized.

### Ledger

Build the linked host client from source. It is not published on npm. Pass its module namespace as `host`, a connected `PqbApp`, and the saved index of an already allocated vault.

```ts
const app = new host.PqbApp(transport);
const adapter = await ledgerCustody(policy, app, host, savedVaultIndex);
```

Opening a vault reads the device script, validates its template, root and record, and requests menu export approval. The host checks the chain and device disclosure, including the co-signature. The device requires user review. The adapter refuses unknown, retired and missing records. The two factories implement the same application interface for different constructions. Never switch an existing vault to a different construction or allocate again on retry.

## Wire the SDK

```ts
import { QsbClient } from "@starknet-innovation/qsb-sdk";

const qsb = new QsbClient({ baseUrl, credentials, signer, authorizations,
  pendingDeposits, custody: adapter.custody });
const { vault } = await qsb.vaults.create({ name: "cold-1", descriptor: adapter.descriptor });
```

Register once after durable recovery setup. Preserve the mapping between the service vault ID and your local key or device record. For an existing vault, reopen its adapter and resume the original SDK job. See the [SDK guide](https://github.com/starknet-innovation/qsb-app/blob/sdk-v0.1.0-rc.1/sdk/README.md) for deposit, job and submission flows. The caller supplies payment signing, credentials, SDK journals and explicit submission approval. The adapter handles PQB authorization for **one vault input, output zero of the recorded deposit, one destination, no helper**. It never submits transactions or requests GPU work.

## Custody obligations

- Independently verify recovery before registration and funding. Bind each seed and its HORS material to one vault across installations. Import prior authorization records before reopening any used vault. Never start a used vault with an empty journal.
- Implement [Policy](src/adapter.ts) with a shared, crash-durable, rollback-resistant store. Each claim must insert atomically, accept the same value again and reject any different value. Never delete or overwrite a claim. Keep the custody journal independent of untrusted clients.
- The chain reader must report Bitcoin Core's `main` network and fresh chain-plus-mempool unspent status, script, amount, confirmations and coinbase flag. Return null for spent or missing outputs. Throw on uncertainty.
- The adapter rechecks the supplied solution with the public SDK, reconstructs the transaction and checks the previous output. Review the exact vault, job, outpoint, destination, amount and fee through a trusted channel. Require positive approval before releasing any one-time material. This is separate from the SDK's final txid approval.
- The journal binds the exact intent and solution, then the backend disclosure digest before authorization. The returned bytes are verified and their hash is claimed before return. Identical retries require fresh checks and deterministic reproduction. Keep claims even if a later check fails. Never resubmit an uncertain withdrawal.
- Protect disclosures and signed transaction bytes from logs. A signed spend intentionally reveals selected preimages and signatures. Keep secrets and credentials off the service except the SDK's authenticated headers and the signed spend's intended disclosures.

## Verify from source

```sh
npm ci
npm test
```

For the hardware interface test, use a separate checkout of the linked Ledger host revision with its JS dependencies installed.

```sh
LEDGER_JS=/absolute/path/to/app-qsb/clients/js npm run test:ledger
```

Tests use disposable data. The real SDK rejects fabricated hits. Isolated orchestration tests replace puzzle and final witness checks in their own test process. The Ledger test uses a simulated device and real host-library computations. These checks do not establish physical-device behavior, a real solve, consensus validity, settlement or production readiness.
