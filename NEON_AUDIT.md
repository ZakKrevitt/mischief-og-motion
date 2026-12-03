# Neon audit fixes, 2 December 2026

These fixes preserve the committed demo media and existing saved outputs. No paid provider calls were made during verification.

| Finding | Frequency (1–10) | Impact (1–10) | Score | Finding addressed |
| --- | --- | --- | --- | --- |
| 82 | 5 | 8 | 40 | Concurrent calls to saveCache() can overwrite motion-cache.json with a stale snapshot and lose a submitted jobId or completed state. |
| 83 | 4 | 8 | 32 | The CI workflow has no concurrency group, so overlapping pushes to main can generate and pay for the same clips twice. |
| 84 | 3 | 2 | 6 | AGENTS.md instructs running `npm run probe` to re-probe the model, but no `probe` script exists in package.json. |
| 85 | 3 | 3 | 9 | loadConfig() tells the user to copy motion.config.example.json, which does not exist in the repository. |

Verification: 42 offline tests passed; TypeScript typecheck passed. Tests use local fixtures or mocked provider responses. Existing demo artifacts are unchanged.
