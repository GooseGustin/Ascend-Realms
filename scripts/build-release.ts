/**
 * Builds the release binaries (issue #165, ADR-0006): the app's `dist` and the
 * SQL schema embedded in the Service, compiled with `bun build --compile` into
 * one executable per OS, plus a `SHA256SUMS` file.
 *
 *   bun run scripts/build-release.ts                 all four targets
 *   bun run scripts/build-release.ts --host          only this machine's target
 *   bun run scripts/build-release.ts --skip-app      reuse packages/app/dist
 *
 * Output goes to `.release/` (gitignored). Each binary is about 100 MB, so
 * nothing here is part of `bun run test`, and no binary is ever committed.
 * Bun cross-compiles, so one Linux runner builds every target.
 */
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ASCEND_VERSION } from "../packages/shared/src/version.ts";
import { CHECKSUMS_ASSET, RELEASE_TARGETS, sha256Hex, targetFor } from "../packages/service/src/release.ts";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, ".release");
const args = process.argv.slice(2);

/** Import specifiers want forward slashes, also on Windows. */
const posix = (file: string): string => file.split(path.sep).join("/");

async function files(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await files(full)));
    else found.push(full);
  }
  return found.sort();
}

async function run(command: string[], cwd = root): Promise<void> {
  const child = Bun.spawn(command, { cwd, stdout: "inherit", stderr: "inherit" });
  if ((await child.exited) !== 0) throw new Error(`Failed: ${command.join(" ")}`);
}

if (!args.includes("--skip-app")) {
  await run([process.execPath, "run", "--cwd", "packages/app", "build"]);
}
const dist = path.join(root, "packages", "app", "dist");
const schemaDirectory = path.join(root, "packages", "service", "src", "db", "schema");
const appFiles = await files(dist);
if (!appFiles.some((file) => file.endsWith("index.html"))) throw new Error(`No built app in ${dist}`);
const schemaFiles = (await files(schemaDirectory)).filter((file) => file.endsWith(".sql"));

// The entry point is generated, not committed: it imports the built files, and
// they do not exist in a checkout that has not built the app.
const lines: string[] = [
  `import { setEmbeddedAssets } from "${posix(path.join(root, "packages", "service", "src", "embedded.ts"))}";`,
];
appFiles.forEach((file, index) => {
  lines.push(`import app${index} from "${posix(file)}" with { type: "file" };`);
});
schemaFiles.forEach((file, index) => {
  lines.push(`import schema${index} from "${posix(file)}" with { type: "text" };`);
});
lines.push("setEmbeddedAssets({");
lines.push("  app: {");
appFiles.forEach((file, index) => {
  lines.push(`    ${JSON.stringify(posix(path.relative(dist, file)))}: app${index},`);
});
lines.push("  },");
lines.push("  schema: {");
schemaFiles.forEach((file, index) => {
  lines.push(`    ${JSON.stringify(path.basename(file))}: schema${index},`);
});
lines.push("  },");
lines.push("});");
lines.push(`const { runCli } = await import("${posix(path.join(root, "packages", "service", "src", "cli-commands.ts"))}");`);
lines.push("await runCli();");

await rm(out, { recursive: true, force: true });
await mkdir(path.join(out, "bin"), { recursive: true });
const entry = path.join(out, "entry.ts");
await writeFile(entry, `${lines.join("\n")}\n`, "utf8");

const host = targetFor(process.platform, process.arch);
const targets = args.includes("--host") ? (host ? [host] : []) : RELEASE_TARGETS;
if (targets.length === 0) throw new Error(`No release target for ${process.platform} ${process.arch}`);

const sums: string[] = [];
for (const target of targets) {
  const outfile = path.join(out, "bin", target.asset);
  console.log(`Compiling ${target.asset} (${target.bunTarget}) for version ${ASCEND_VERSION}`);
  await run([process.execPath, "build", "--compile", `--target=${target.bunTarget}`, entry, `--outfile=${outfile}`]);
  sums.push(`${sha256Hex(new Uint8Array(await Bun.file(outfile).arrayBuffer()))}  ${target.asset}`);
}
await writeFile(path.join(out, "bin", CHECKSUMS_ASSET), `${sums.join("\n")}\n`, "utf8");
console.log(`Built ${targets.length} binaries and ${CHECKSUMS_ASSET} in ${path.join(out, "bin")}`);
