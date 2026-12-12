# AlphaForge Testnet dependency review

Status: APPROVED by the user on 2026-10-01 for ethers 6.17.0 and the listed locked graph. Installation uses disabled lifecycle scripts. Licensing policy disposition and complete release checks remain required.

Wallet address recovery, ABI encoding and isolated executor transaction construction need a maintained implementation. Candidate: ethers 6.17.0, official npm registry, exact pins and lifecycle scripts disabled. The application will use its local cryptographic/encoding functions; its automatic provider discovery, ENS, CCIP, AlchemyProvider and network fallbacks will not be used. Existing bounded, chain-checked transport remains authoritative.

Official release: https://github.com/ethers-io/ethers.js/releases/tag/v6.17.0
Official source commit from npm gitHead: `b48bfe34b11e059c4418718f9cad4e6cbe4c0680`.

A separate metadata-only resolution on 2026-10-01 used Node 24.21.0 / npm 11.19.1. npm audit returned zero known advisories for this exact candidate graph. This is not an independent security audit. The graph includes older crypto libraries and a prerelease aes-js transitively; versions remain explicit review inputs, not hidden upgrades. Acceptance requires root lockfile/SBOM checks and the full existing CI matrix.

| Package | Version | License |
| --- | --- | --- |
| @adraffy/ens-normalize | 1.11.1 | MIT |
| @noble/curves | 1.2.0 | MIT |
| @noble/hashes | 1.3.2 | MIT |
| @types/node | 22.7.5 | MIT |
| aes-js | 4.0.0-beta.5 | MIT |
| ethers | 6.17.0 | MIT |
| tslib | 2.7.0 | 0BSD |
| undici-types | 6.19.8 | MIT |
| ws | 8.21.0 | MIT |

Candidate lockfile SHA-256: `1426537eba651c058b2b882916d0fb6b875eef8743b1e28cb4c76fa8df948613`.
Ethers tarball integrity: `sha512-BpyrpIPJ3ydEVow8zGaz1DuPS7YU8DcWxuBnY9a0UA/lvAPwrMr+EPXsfrul628SRaekPNeIM4UFh/91GWZang==`.

Approval covers only this version and its listed locked graph. No signature or broadcast is performed by doctor, bootstrap, tests or CI. Browser authentication signatures and operator execution remain distinct runtime capabilities.

## Official V3 artifacts (user-approved)

Actual V3 protocol qualification and later Testnet deployment will use only the official, integrity-checked creation/runtime bytecode and ABI artifacts listed below. No old JavaScript/Hardhat/OpenZeppelin dependency graph is installed. No compiler change is proposed. Upstream licenses and source links must travel with these artifacts.

| Official release | Selected artifacts | Tarball SHA-256 |
| --- | --- | --- |
| @uniswap/v3-core 1.0.1 | UniswapV3Factory | `141b001e2a376fff867cb24e0713b2834095cb1250c13aae263d9a646446d329` |
| @uniswap/swap-router-contracts 1.3.1 | QuoterV2, SwapRouter02 | `efad19ccb35c90338981f06ef7acc6daa5cce7a8139611167270eb7b2a1e26df` |

Core's original BUSL-1.1 notice specifies a change date no later than 2023-04-01 and GPL-2.0-or-later as its change license. The original notice remains preserved. Router/Quoter artifacts are declared GPL-2.0-or-later. These are outside the current npm license allowlist; the proposal is an artifact-specific admission, not a global GPL allowlist. Original sources: https://github.com/Uniswap/v3-core/tree/ed88be38ab2032d82bf10ac6f8d03aa631889d48 and https://github.com/Uniswap/swap-router-contracts/tree/550c0f20373a487996fcc957075377b67af9df07 .

Also approved: an exact license admission for npm `tslib@2.7.0` under 0BSD, part of the already approved ethers graph. No other 0BSD package/version is admitted. New/replaced versions require renewed review. User-approved review expiry for both narrow admissions: 2026-11-01; expired admissions block release rather than silently renew.

The user approved both exact license admission scopes on 2026-10-01. No global GPL or 0BSD admission is introduced.

## Renewal on 2026-12-02

The user renewed the existing four exact license admissions through 2027-03-02T00:00:00Z. The renewal covers the locked 0BSD tslib 2.7.0 package and the three previously approved Uniswap artifacts listed above. The original approval expired on 2026-11-01.

The cached tslib tarball matches its approved SHA-512 integrity. The Uniswap factory, quoter and router files match the individual SHA-256 digests recorded in the original review's vendor manifest at commit `3cb9caa810e34d8ff9f9a6c68b5ef674f489689e`. The same artifact bytecode, source commits, license notices and package versions remain the inputs to release verification. The next release review is due before the new expiry.

## December 2026 dependency audit

On 2026-12-02 the npm registry reported 19 affected package entries on the preceding lockfile, including one critical and three high. The updated lockfile passed `npm run audit:dependencies` with zero advisories across 227 dependencies on Node 24.21.0 and npm 11.19.1. `npm ci --ignore-scripts` checked the locked tarballs and `npm run supply:build` regenerated the SPDX inventory.

Fastify 5.12.6 and Vite 8.2.4 carry fixes within their existing release lines. `@fastify/static` 10.1.9, ESLint 10.15.0 and typescript-eslint 8.73.0 accept the fixed glob 14.0.7 and minimatch 11.0.10 dependency paths. The lock uses cross-spawn 7.1.0 and fast-uri 3.1.9 or 4.2.3 according to each consumer's major version.

Ethers 6.17.0 pins the affected ws 8.21.0. A parent-specific override selects ws 8.23.0 for ethers. The npm tarball is MIT-licensed, declares Node >=10, and has no required runtime dependencies. The package's recorded upstream source is [websockets/ws at d3872194](https://github.com/websockets/ws/tree/d3872194f8f82e30732e6fbd89ea8cd4014b3474). Its registry integrity is `sha512-wCkmX8QMOrKjgO8HW2WyDbTSGeqkocxgDzS9iR79rEAexty6/2qzilx3Ag8Tqf9ykop3irLKle0MtVn5qjVnoQ==`. The remaining versions in the October ethers table are preserved. This replacement requires explicit approval for the amended ethers graph before release.

The prior lockfile SHA-256 was `5f12d572538c559793a1965ab8b612a5fb730c84483a101c70f25aa658297650`. The updated lockfile SHA-256 is `347585bb306b841ce1cb7977195784c306f78e58c6792d989fcd92a2f4f92d02`.

## December 12, 2026 · Multichain development dependency

The OSV and npm checks for `a6465f0409912deaed5f0598077955bd449ad491` reported [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) in cross-spawn 7.1.0. The development override pins 7.1.1, the patched 7.x version. The npm tarball matches `sha512-5C1f5EJPk6MZcJQRmWrfv8T5Vo+9H/OIZTOJdrTAZlmQDeMdmZxMQD6IHJMkvmF253SajbDvJ8UHJy3xjj9tyA==`. It retains the MIT license and the same dependencies, with no install hooks. The registry records source revision `f408280b07671b1c24d22c7282259016da80403a`.

Only the cross-spawn version, tarball URL and integrity changed in the lockfile. Its new SHA-256 is `6a92db0ff8de51afccc3ad77f640603cc0356fe84fd5a7978327d6d24e790c43`. The ethers and ws entries remain unchanged.

The user approved the exact ethers 6.17.0 to ws 8.23.0 override described above on 2026-12-12. The source lock at `ae4d85bafb4f83eabcd8eb454c9aecd050d65219` retains the reviewed registry URL and integrity. The npm audit returned zero advisories and OSV-Scanner 2.6.0 reported no findings over 372 input identities. These observations are bound to this dependency graph and date.
