---
created: 2026-10-12
updated: 2026-12-23
---

# Remove the Bundle Retry

[Bun's maintainers confirmed](https://github.com/oven-sh/bun/issues/22941#issuecomment-6942386465) that
[the resolver fix](https://github.com/oven-sh/bun/pull/40016) shipped in Bun 1.4.1.
Sky's [pinned version](../../../.bun-version) includes it.
The workaround still rebuilds the client when every error is a `ResolveMessage`, even for a genuinely missing import.

1. In [`buildAssets`](../../../src/web/bundle.ts), remove `unresolvedOnly` and the retry wrapper.
   Rename `once` to `build`. Keep the separate fallback that builds without extensions if an extension fails.
2. From `src/`, repeat `bun test web/bundle_test.ts` with the retry removed.
   Use this filter so Bun scans for tests, the step that originally triggered the failure.
3. Confirm the bundle and browser tests pass in [Linux CI](../../../.github/workflows/tests.yml) without the retry.
   The earlier 41 successful runs on macOS used Bun 1.4.4.
