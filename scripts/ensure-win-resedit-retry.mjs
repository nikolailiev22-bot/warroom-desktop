#!/usr/bin/env node
/**
 * Ensures app-builder-lib's Windows resEdit.js retries transient EBUSY/EPERM/UNKNOWN
 * file locks (commonly caused by Windows Defender scanning the freshly copied .exe).
 * Keeps pnpm-lock.yaml untouched to avoid upstream merge conflicts.
 */

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const pnpmDir = NodePath.join(repoRoot, "node_modules", ".pnpm");

if (!NodeFS.existsSync(pnpmDir)) {
  process.exit(0);
}

const entries = NodeFS.readdirSync(pnpmDir).filter((name) => name.startsWith("app-builder-lib@"));

const TARGET =
  "    await (0, promises_1.writeFile)(opts.file, Buffer.from(executable.generate()));";
const REPLACEMENT = `    const outBuf = Buffer.from(executable.generate());
    for (let attempt = 0; attempt < 40; attempt++) {
        try {
            await (0, promises_1.writeFile)(opts.file, outBuf);
            break;
        }
        catch (err) {
            if (err && (err.code === "EBUSY" || err.code === "EPERM" || err.code === "UNKNOWN") && attempt < 39) {
                await new Promise(resolve => setTimeout(resolve, 500));
                continue;
            }
            throw err;
        }
    }`;

let patchedCount = 0;
for (const entry of entries) {
  const resEditPath = NodePath.join(
    pnpmDir,
    entry,
    "node_modules",
    "app-builder-lib",
    "out",
    "util",
    "resEdit.js",
  );
  if (!NodeFS.existsSync(resEditPath)) continue;
  const content = NodeFS.readFileSync(resEditPath, "utf8");
  if (content.includes("const outBuf = Buffer.from(executable.generate());")) {
    continue;
  }
  if (!content.includes(TARGET)) {
    console.warn(`[ensure-win-resedit-retry] Unexpected format in ${resEditPath}; skipping.`);
    continue;
  }
  NodeFS.writeFileSync(resEditPath, content.replace(TARGET, REPLACEMENT), "utf8");
  patchedCount += 1;
}

if (patchedCount > 0) {
  console.log(`[ensure-win-resedit-retry] Patched ${patchedCount} resEdit.js file(s).`);
}

// Also guard @electron/fuses writeFile against transient Windows Defender EBUSY locks.
const fuseEntries = NodeFS.readdirSync(pnpmDir).filter((name) =>
  name.startsWith("@electron+fuses@"),
);
const FUSE_TARGET = "    await fs.writeFile(fuseFilePath, electron);";
const FUSE_REPLACEMENT = `    for (let attempt = 0; attempt < 40; attempt++) {
        try {
            await fs.writeFile(fuseFilePath, electron);
            break;
        }
        catch (err) {
            if (err && (err.code === "EBUSY" || err.code === "EPERM" || err.code === "UNKNOWN") && attempt < 39) {
                await new Promise(resolve => setTimeout(resolve, 500));
                continue;
            }
            throw err;
        }
    }`;

let fusePatchedCount = 0;
for (const entry of fuseEntries) {
  const fuseIndexPath = NodePath.join(
    pnpmDir,
    entry,
    "node_modules",
    "@electron",
    "fuses",
    "dist",
    "index.js",
  );
  if (!NodeFS.existsSync(fuseIndexPath)) continue;
  const content = NodeFS.readFileSync(fuseIndexPath, "utf8");
  if (content.includes("for (let attempt = 0; attempt < 40; attempt++)")) continue;
  if (!content.includes(FUSE_TARGET)) continue;
  NodeFS.writeFileSync(fuseIndexPath, content.replace(FUSE_TARGET, FUSE_REPLACEMENT), "utf8");
  fusePatchedCount += 1;
}

if (fusePatchedCount > 0) {
  console.log(`[ensure-win-resedit-retry] Patched ${fusePatchedCount} @electron/fuses file(s).`);
}
