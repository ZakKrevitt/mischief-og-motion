import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveCache } from "../src/app/cache.ts";

test("concurrent saves cannot let an older rename overwrite a later paid-job snapshot", { timeout: 3000 }, async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "ordered-save-"));
  const rename = fs.rename;
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const firstRename = new Promise<void>((r) => { entered = r; });
  let renames = 0;
  mock.method(fs, "rename", async (...args: Parameters<typeof rename>) => {
    if (++renames === 1) { entered(); await gate; }
    return rename(...args);
  });
  syncBuiltinESMExports();
  try {
    const file = join(dir, "cache.json");
    const value = { version: 1 as const, entries: {} };
    const save = () => saveCache(file, value);
    const change = () => Object.assign(value.entries, { second: { jobId: "paid-second" } });
    const first = save(); await firstRename;
    change(); const second = save();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(renames, 1, "later save must wait for the earlier rename");
    release(); await Promise.all([first, second]);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).entries.second.jobId, "paid-second");
  } finally {
    release(); mock.restoreAll(); syncBuiltinESMExports();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
