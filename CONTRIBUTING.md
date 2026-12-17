# Contributing

Use small, focused changes. Report the Token Monitor version, operating system version, language, selected period, and steps to reproduce. Use synthetic counters and session titles in fixtures and screenshots.

Run `npm run verify` and `npm run build`. For changes to the manifest, import, host data or layout, run the relevant host and Chromium commands in [README.md](README.md). For layout changes, check both themes and 240 and 340 CSS px with detailed and compact sessions.

The automated Electron check requires the Token Monitor 0.109.0 app bundle and macOS `sandbox-exec`. It uses a disposable, pre-seeded profile, denies Internet access and access to the real home directory, and disables Chromium's nested sandbox only inside that isolated process. It exercises the real preload, Settings language control, and plugin IPC with synthetic usage.

```sh
npm run --silent test:electron -- "/path/to/Token Monitor.app"
```

The managed installer test exercises the directory and file entry points below the native file picker. To exercise the picker manually, use a disposable profile to verify folder and package import, explicit trust, and disable/re-enable.

Use a Conventional Commit-style title, such as `fix(home): keep the cache value visible in narrow sessions`. In a pull request, describe the behavior change and checks run. Report Node and host parser checks, Chromium renderer checks, and Electron checks separately. Include a focused regression check for a bug fix where practical.

Document any code or asset adapted from another project, including its source revision and required license notices.
