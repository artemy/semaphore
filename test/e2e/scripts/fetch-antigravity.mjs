// Downloads the Antigravity CLI (`agy`) for the e2e tests. It is not on npm,
// so this pins one release, like package.json pins the other agents, and
// checks its sha512. Runs on `npm install` (postinstall) and does nothing if
// the binary is already there. A failure only warns: the other agents still
// run, and the Antigravity tests skip with the reason.
//
// To update: take version, url and sha512 from
// https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/<platform>.json
// for each platform below (the install script at
// https://antigravity.google/cli/install.sh reads the same manifests).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const VERSION = "1.5.25";
const BASE = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${VERSION}-4542227695927296`;
const RELEASES = {
  linux_amd64: ["linux-x64/cli_linux_x64.tar.gz", "b14aeb6be86ba4111ed327e18c6b7b624bb17d34dbf9d72b9e3abb77af7caf1108a45fe6f480764f1e95adeb684bc4112642bc0ce4d5a7637a6eef74edf85e0a"],
  linux_arm64: ["linux-arm/cli_linux_arm64.tar.gz", "dc0b974affde9623b159eec34d72fd48f0d220538a7fa60c68ff78615e65b732a3e02069f0c46c3c7d25493a19f9a6da6fe60dd71d35dc3eb1dc5718b747d446"],
  linux_amd64_musl: ["linux-x64-musl/cli_linux_x64_musl.tar.gz", "2b61481376d21aae1bd1f940b23b10a84aa7c123e7fd6c07983b9de1899969eabdc1a19a480d4aa94a30eed02ab7f4a6eefae5922c67f486aea93fb8b5f8820a"],
  linux_arm64_musl: ["linux-arm-musl/cli_linux_arm64_musl.tar.gz", "cb8e95157889f8b38b32eaa75b530473e602cdc800b7026ca30aae31fe3acd0ccfe7ad4f77f682350455f9507756811fe83d6835e7198eb89109cef1bf250195"],
  darwin_amd64: ["darwin-x64/cli_mac_x64.tar.gz", "243220c0275aa4349300cbbe9e59da3ed0eb60c753d0acaada777aa5bfe5862a03cc883df19e2cd126ed3e537d10faf1d38681ec61cb0e4edf278fb6300ccac5"],
  darwin_arm64: ["darwin-arm/cli_mac_arm64.tar.gz", "e007426b67a3fbff14bd954c1061cb839b3229562731a5a4968448bddcf4a68c0d6d55e5ed6de0bbf049673e31a4fd3b50522848b6e0c142996ed79352c2e40a"],
};

const E2E_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(E2E_DIR, ".bin", `antigravity-${VERSION}`);

/** Where the pinned binary is (or will be) installed. */
export const BINARY = join(DIR, "antigravity");

function platform() {
  const arch = { x64: "amd64", arm64: "arm64" }[process.arch];
  if (!arch || !["linux", "darwin"].includes(process.platform)) return null;
  if (process.platform === "darwin") return `darwin_${arch}`;
  const musl = !process.report?.getReport().header.glibcVersionRuntime;
  return `linux_${arch}${musl ? "_musl" : ""}`;
}

async function main() {
  if (existsSync(BINARY)) return;
  const p = platform();
  if (!p) throw new Error(`no Antigravity CLI build for ${process.platform}/${process.arch}`);
  const [path, sha512] = RELEASES[p];
  console.log(`Downloading Antigravity CLI ${VERSION} (${p}) for the e2e tests...`);
  const res = await fetch(`${BASE}/${path}`);
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  const actual = createHash("sha512").update(data).digest("hex");
  if (actual !== sha512) throw new Error(`sha512 mismatch for ${path}`);

  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  const archive = join(DIR, "cli.tar.gz");
  writeFileSync(archive, data);
  execFileSync("tar", ["xzf", archive, "-C", DIR]);
  rmSync(archive);
  if (!existsSync(BINARY)) throw new Error(`the archive has no "antigravity" binary (found: ${readdirSync(DIR).join(", ")})`);
  chmodSync(BINARY, 0o755);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.warn(`warning: Antigravity CLI not installed, its e2e tests will be skipped: ${e.message}`);
  });
}
