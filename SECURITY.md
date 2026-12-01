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
- The package uses Firebase Auth and Analytics only. `npm audit` reports `@grpc/grpc-js` through Firestore's Node build, which browser builds do not load.
- Client side role and claim checks only decide what the UI shows. The server must authorize every request on its own.
