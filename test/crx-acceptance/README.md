# Self-hosted CRX acceptance

Tracks #163. The Linux job builds the full minified Orna payload. Two macOS
jobs test actual Chrome and Edge with ordinary removable user configuration
profiles, native consent, temporary trusted HTTPS origins and disposable CRX
signing identities. No production private key, native host or managed-device
enrollment is used. The test observes the running version, stable test ID and
storage sentinel across installation, native on-demand update and restart.
The harness disconnects CDP while observing idle activation and records whether the staged native update activates in-session or only on normal browser restart. Periodic scheduling is not covered. A restart-only result does not establish in-session activation; production rollout must address that separately if required. CI-only GUI tools are not part of Orna.

The CRX distribution will be a new installation channel. Legacy extension-ID
continuity and existing-user migration are out of scope. The new production
signing key and ID must remain stable across releases (#164).

Phase 2 reuses the release-format CRX builder, independent signature/ZIP verifier
and profile generator in `scripts/crx_package.py`. The acceptance harness uses
a disposable identity and temporary trusted origin, and adds only its test
status page and marker. It does not publish a production release.
