# Persistent data schema compatibility

Issue [#187](https://github.com/SwordInfra/Orna/issues/187) establishes
Schema V1 during the 0.0.x development cycle. The first released extension
that initializes the schema marker is the compatibility baseline; it is
not tied to 1.0.0. The first schema-aware release is planned as 0.0.69.
The framework runs at worker startup. Compatibility
starts at V1; migrating pre-baseline releases is out of scope.

## Version boundaries

The local data schema marker `ornaDataSchema` is an integer independent
of the manifest version, JSON backup format, cloud API and D1 migrations.
Current and minimum supported schema are both 1. Compatible additions
do not bump the schema; incompatible layout or semantic changes require
a consecutive migration and frozen historical fixtures. Future releases
must retain the migration path from V1 unless an explicit support policy
and safe recovery path supersede it.

## Account library ownership baseline (#204)

The candidate retains record schema V1 but introduces the independent
`ornaAccountLibraryLayoutV1` ownership marker. Library keys in the inventory
below are logical keys within `ornaLibrary:<encoded-owner>:` namespaces.
Account and guest data are separate; pre-isolation shared keys are retained
in quarantine, not assigned to the current login. See
[account-owned library isolation](account-library-isolation.md) for the
migration and access contract. Downgrade to the shared-library runtime is
unsupported.

## V1 persistence inventory

| Store | Data | Ownership |
| --- | --- | --- |
| storage.local | bookIndex, book:<id> | Authoritative per-record metadata, progress, statistics, identity index; membership committed together with index. Null tombstones may remain after cleanup. |
| storage.local | shelves | Authoritative categories |
| storage.local | uiLanguage, uiTheme, welcomeIntroduced, welcomeAuthorizationPending, coverAuthorizationIntroSeen | Device preferences and onboarding |
| storage.local | swordlabAccountCredential | Sensitive account credential; never export through migration logs |
| storage.local | ornaCloudLibraryV1, ornaCloudProgressV1, ornaPdfStorageV1 | Sync identity, pending operations, conflict state and PDF storage metadata; preserve |
| storage.local | ornaCloudSyncStatusV1, coverStatuses, nativeProgressDb, nativeProgressProfileMarker | Rebuildable status, cover and profile hints |
| IndexedDB | weblibrary-covers / covers (DB version 1) | Rebuildable cover blobs; no V1 changes |
| storage.local | ornaCrxUpdateActivationIntent | Short-lived activation receipt, owned by the independent native update controller; not part of the user-data schema |
| storage.session | transient samples, discovery, update and visual progress state | Ephemeral; not a durable schema migration target |

The baseline is defined exclusively by the current layout and fields the
current application consumes. Fresh storage initializes V1. Existing
unversioned data that already matches the current layout can be marked V1
without converting it. Unrelated keys (including retired installer state,
unused feature fields and diagnostics) are not schema members: their names
and values are ignored, not enumerated, validated, migrated or deleted.
They do not establish a valid current layout on their own.

Unsupported earlier record layouts and malformed current data are not
converted to V1. Fail closed if there is no recognizable current layout or
if current record invariants fail. Preserve data for recovery, do not
silently reset or downgrade, and do not log credentials or record content.
There is no pre-V1 migration or compatibility commitment.

## Migration protocol

The migration runner coalesces initialization calls per storage instance.
A future migration prepares a replacement patch, validates it before
writing, persists a journal (`ornaDataMigration`), applies and re-reads
the patch, validates persisted invariants, then commits the next marker.
An interrupted run replays the journal patch rather than recalculating
against partially updated values. Never remove authoritative keys as
part of an uncommitted transition. Cross-store migrations must add an
explicit durable transaction or checkpoint protocol; the current runner
does not coordinate IndexedDB writes.

V1 itself introduces only a marker; there is no production V2 migration.
Synthetic migrations are for tests only. The background worker owns the migration; no extension page runs a second
migration. A readiness RPC gates popup, library, welcome, account and
offscreen entry points. Queued mutations, permission callbacks, account
operations, PDF storage, automatic and manual cloud synchronization all
wait for readiness; storage events during migration are not dispatched
as business changes. Read-only theme and language presentation hints
are safe before readiness. On failure the user sees localized recovery
guidance instead of an empty library; reload Orna to retry transient
failures. Never uninstall or clear extension storage to recover data.

The frozen sanitized fixture in `test/fixtures/schema/v1-unversioned.json`
covers local and online PDF records, web records, a cloud-restored local
PDF, categories, progress, statistics, preferences, cover metadata and
pending sync changes. Current-version browser regression verifies fresh V1
initialization, persisted records and actual cover blobs, and V1 retention
across restart. Synthetic test-only transitions exercise multi-hop,
interruption and replay. No real V2 migration, pre-V1 compatibility,
or native CRX migration acceptance is required for establishing V1.
The repository's existing upgrade regression is independent of this
schema contract. Once a real incompatible schema is introduced, retain
released fixtures and verify migration from supported schema versions,
including native upgrades where applicable. No server schema rewrite is
needed for this baseline.
