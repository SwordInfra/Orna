# macOS Edge native authorization refresh

The original experiments established that installing a normal user configuration
profile alone did not activate the policies within 30 seconds, even with Edge
launched through LaunchServices (run 47072912320, qualified=false). The native
handoff succeeded in run 47057893243 with a custom data directory. Stop running
passive probes on PRs; retain the old experiment as historical evidence.

The production candidate for the default browser is:

```sh
"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
  --refresh-platform-policy --no-startup-window
```

For an explicitly configured data directory, use that exact directory as the
additional argument. Do not restart the browser or manually reload policies.

The PR workflow runs two independent hosted macOS fixtures:
- **native**: real Edge, isolated data directory, CDP records all newly created
  page targets and existing browser PID and pages. Both exact mandatory
  current-user platform policies must be effective after the native command.
- **native-default**: disposable hosted runner, ordinary Edge data directory,
  no user-data-dir or remote debugging switch. The fixture prepares the
  policy observer before installing the profile, uses the browser's Export
  to JSON for exact live policy values, and samples original window IDs and visible tab titles without AppleEvents.
  This checks the default command and sampled visible window/tab stability; only the
  CDP fixture can observe every transient target. Test-only UI interaction is
  not part of production refresh.

The workflow fails if native refresh does not qualify. No signing or production
credentials, managed-device enrollment, changes to Gatekeeper, native host,
or permanent companion app are required. Neither test proves that a webpage
can execute a native command. Website integration requires a separate
user-authorized launch mechanism; no production flow is changed here.
