# Cache Overview for Token Monitor

Cache Overview adds cache hit rates below the Home cost, after the share in each model row, and beside the usage or context meter in recent session rows. It follows the app language, including Auto (system), and supports English, Simplified and Traditional Chinese, Japanese, Korean, Brazilian Portuguese, and Spanish.

<img src="docs/images/cache-overview-home-light.png" width="340" alt="Token Monitor Home in light mode showing cache hit rates for total usage, models, and sessions">

*Cache Overview shown with sample data.*

## Compatibility and installation

Requires Token Monitor 0.109.0 or later.

1. Open **Settings → Plugins → Installed → More actions**.
2. Import `cache-overview-1.0.0.tmplugin` from the [release](https://github.com/huangdengdui/token-monitor-cache-hit/releases/tag/v1.0.0), or import the `cache-overview/` folder from the source tree.
3. Review the package, then trust and enable it. You can also install it disabled and enable it later.
4. Return to Home. Disabling the plugin removes its readouts.

## Reading the rates

- Home and model rates divide cache reads by total tokens minus output and unclassified tokens. These rates follow the selected period and source. Model names follow the host's merged aliases. An asterisk indicates that the displayed rate covers the measured portion.
- Recent session rates divide cache reads by the sum of uncached input, cache reads, and cache writes. Each session must reconcile with its total and output. A grouped row is calculated from the sum of its reconciled members.
- A dash means the rate is unavailable. Zero requires reported cache evidence. A positive rate that rounds to zero is shown below the first displayed percentage increment, for example `<0.1%` in English. Hover text and accessible descriptions use the same value.

The renderer uses only the snapshot and row keys supplied to Home. The plugin has no backend, network requests, additional file reads, or persistent data.

## Development

Use Node.js 22.22 or newer. There are no npm dependencies to install.

```sh
npm run verify
npm run build
```

`verify` checks syntax, language coverage, rate semantics, and deterministic packaging. `build` writes the versioned package and its SHA-256 sidecar under `dist/`. The checked-in `cache-overview/` folder is already importable.

Run the installed host's package parser, session projection and managed installation checks in Node. These tests use a disposable directory.

```sh
npm run --silent test:host -- "/path/to/app.asar"
```

The installer test uses synthetic versions to check version ordering and compares an existing build in `dist/` when available.

Run the installed renderer and settings UI in Chrome for Testing with synthetic data and mock IPC. Run once from the source folder and once from the built package. Screenshots are written to `dist/evidence/`.

```sh
npm run --silent test:browser -- "/path/to/app.asar" '/path/to/chrome-for-testing'
npm run --silent test:browser -- "/path/to/app.asar" '/path/to/chrome-for-testing' --package
```

For an older independent Chromium that lacks `Element.moveBefore`, add `--compat-move-before` to the browser command. This supplies a fallback only for the renderer fixture. The Electron check uses the desktop app's native implementation.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the Electron check and the scope of each check. See [LICENSE](LICENSE) for the license. Cache Overview is an independent plugin for [Token Monitor](https://github.com/Javis603/token-monitor). The Home integration follows its [plugin author documentation](https://javis-ai.com/token-monitor/docs/plugin-quickstart.html).
