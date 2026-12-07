# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 0.19.x | Yes |
| Older | No |

Only the latest minor release receives security fixes. Upgrade before reporting.

## Reporting a vulnerability

Do not open a public issue for a security problem.

Report it privately through [GitHub security advisories](https://github.com/thzero/library_client_firebase/security/advisories/new). Include:

- the version of `@thzero/library_client_firebase` affected
- a description of the problem and its impact
- steps or code to reproduce it

You should get an acknowledgment within 7 days. Once a fix is released the advisory is published with credit to the reporter, unless you ask otherwise.

## Deployment notes

- The server must verify every Firebase ID token and allowlist the accepted `providerId` values. Nothing on the client enforces either.
- The proof service keeps its one time sign in in memory only and signs out when done, even when getting the token fails.
- The package uses Firebase Auth, and Analytics and App Check when configured. Both are loaded only when configured.
- `appCheck.debugToken` is applied only in development builds. Anyone holding a registered debug token can pass App Check, and the configuration ships in the client bundle, so never put one in a shared or production configuration.
- Client side role and claim checks only decide what the UI shows. The server must authorize every request on its own.

## Known advisories

`firebase` 13.4.0, the latest release, pulls in:

- `@grpc/grpc-js` 1.9.16, through `@firebase/firestore`: [GHSA-m9gg-hp2v-232j](https://github.com/advisories/GHSA-m9gg-hp2v-232j), [GHSA-f596-whhp-79r4](https://github.com/advisories/GHSA-f596-whhp-79r4)
- `websocket-driver` 0.8.2, through `@firebase/database`: [GHSA-mxfr-rg9v-vp3c](https://github.com/advisories/GHSA-mxfr-rg9v-vp3c), [GHSA-pgmr-8h6h-x8vv](https://github.com/advisories/GHSA-pgmr-8h6h-x8vv). The lock file now resolves the fixed 0.8.3.

Both are used only by Firebase's Node build, which browser builds do not load, so browser exposure is negligible. They are accepted until a `firebase` release ships fixed versions, and `firebase` is upgraded directly then. npm's suggested downgrade to `firebase` 9.14.0 is not taken, and no `overrides` are used.
