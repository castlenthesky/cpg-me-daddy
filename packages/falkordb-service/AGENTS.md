# packages/falkordb-service: agent notes

Status: U5.1.2 skeleton, every export REAL (no SEAT left). `@cpg/falkordb-service` is the FalkorDB client
(`FalkorClient`, `Timed<T>` on every query), the service facade (`startFalkorService` returning a
`FalkorService` with `GraphService` and `AdminService`) and the server lifecycle in two modes: `remote`
(probe and connect only) and `docker` (run the pinned image). Spawned mode is ABSENT (ND-2): asking for it
throws `ServerError('unsupported_mode')` whose remedy points at docker and remote. Ported from archive 27361a3
`packages/falkordb-service` minus the spawned/download/manifest/acquire/cache/checksum pipeline and
`findRedisServer`. Root `AGENTS.md` applies.

- Knows FalkorDB, nothing about cpg: no `@cpg/*` import. cpg's branding and defaults live in
  `packages/store/src/falkor/falkordb.config.ts`.
- Reads no environment and no config file: every value arrives in a `FalkorConfig` built by
  `defineFalkorConfig` (C-STORE may_not: read config from the host). Remote mode has no default port.
- `falkordb` is the one runtime dependency, exact-pinned, imported only in `src/client.ts`.
- Reads go through `GRAPH.RO_QUERY`; `TIMEOUT <ms>` is the driver's trailing argument, never `CYPHER timeout=`
  (INV-18). `explain` alone builds the `CYPHER k=v` prefix (`queryParamsToString`, mirroring the driver's
  unexported serializer).
- Write socket timeout (INV-19): `writeSocketTimeoutMs` (>= 2 * queryTimeoutMs, enforced in config) goes to
  node-redis `socket.socketTimeout`, the only driver option that bounds the wait for a reply. It is
  connection-wide and an idle timeout: an idle connection is dropped and re-dialled after that long.
- Unit tests only: local node:net RESP fakes on OS-chosen ports, a stand-in `docker` shell script in a temp
  dir, and `FalkorClient` subclasses over a fake `FalkorDriver`. Never connect to port 6379 (the owner's
  instance) from a test. The integration instance is cpg-test on 6381, reached only through
  `packages/store/test/support/falkordb.ts`.
- Remedies name what an installed user can do, in the caller's own setting names (`FalkorBranding`); never
  a repo script.
