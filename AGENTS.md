# AGENTS.md

- Keep `cache-overview/` directly importable and list each distributed file in its manifest. Keep plugin, view and package identities aligned.
- Preserve the measured accounting rules in `metrics.mjs`. Make Home integration changes in `ui.mjs` and `style.css`, scoped to the mounted plugin. Clean up DOM, scheduled work, and listeners when the extension is disabled.
- Use English for developer documentation, comments, and logs. Keep the seven UI translations and English fallback complete. Verify visible and accessible text together when changing a label.
- Use Node.js 22.22+ and its built-in modules. Run `npm run verify` before submitting changes. For host-sensitive changes, run the relevant integration checks in [CONTRIBUTING.md](CONTRIBUTING.md).
- Use synthetic data and disposable profiles for integration tests. Keep generated packages, screenshots, and local logs out of source control.
