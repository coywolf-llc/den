import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { runCommand } from "citty";
import { statusCommand } from "../../src/cli/commands/status.js";

const DID = "did:web:pds.example.com";

const pds = vi.hoisted(() => ({
	missing: [] as string[],
	active: false,
}));

// Identity and federation checks resolve over the network. Media is the
// check under test, so it stays real.
vi.mock("../../src/cli/utils/checks.js", async (original) => ({
	...(await original<typeof import("../../src/cli/utils/checks.js")>()),
	checkDidResolution: async () => ({ ok: true, resolveMethod: "did:web" }),
	checkHandleResolutionDetailed: async () => ({
		ok: true,
		httpDid: DID,
		dnsDid: null,
		methods: ["HTTP"],
	}),
	checkAppViewIndexing: async () => ({ ok: true, message: "indexed" }),
}));

vi.mock("../../src/cli/utils/pds-client.js", () => ({
	PDSClient: class {
		async healthCheck() {
			return true;
		}
		async getAccountStatus() {
			return {
				activated: true,
				active: pds.active,
				validDid: true,
				repoCommit:
					"bafyreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy",
				repoRev: "3krevision",
				repoBlocks: 1000,
				indexedRecords: 500,
				expectedBlobs: 294,
				importedBlobs: 815,
			};
		}
		async listMissingBlobs() {
			return {
				blobs: pds.missing.map((cid) => ({
					cid,
					recordUri: `at://${DID}/app.bsky.feed.post/${cid}`,
				})),
			};
		}
		async getAllRelayHostStatus() {
			return [{ relay: "us-east", status: "active" }];
		}
		async getFirehoseStatus() {
			return { subscribers: [], latestSeq: 1 };
		}
	},
}));

describe("pds status", () => {
	let tempDir: string;
	let originalCwd: string;
	let lines: string[];
	let exit: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		pds.missing = [];
		pds.active = false;
		lines = [];
		vi.spyOn(console, "log").mockImplementation((...parts) => {
			lines.push(parts.join(" "));
		});
		exit = vi.spyOn(process, "exit").mockImplementation((code) => {
			throw new Error("exit " + code);
		});
		originalCwd = process.cwd();
		tempDir = mkdtempSync(join(tmpdir(), "status-test-"));
		writeFileSync(
			join(tempDir, "wrangler.jsonc"),
			JSON.stringify({
				name: "test-worker",
				vars: {
					PDS_HOSTNAME: "pds.example.com",
					DID,
					HANDLE: "pds.example.com",
				},
			}),
		);
		writeFileSync(join(tempDir, ".dev.vars"), "AUTH_TOKEN=token\n");
		process.chdir(tempDir);
	});

	afterEach(() => {
		process.chdir(originalCwd);
		rmSync(tempDir, { recursive: true, force: true });
		vi.restoreAllMocks();
	});

	// Colors are on in CI and would split the text being compared.
	const output = () => stripVTControlCharacters(lines.join("\n"));

	it("fails an active account whose imported media is missing", async () => {
		pds.active = true;
		pds.missing = ["bafy1", "bafy2"];

		await expect(runCommand(statusCommand, { rawArgs: [] })).rejects.toThrow(
			"exit 1",
		);

		expect(output()).toContain("✗ 2 of 294 migrated blobs missing");
		expect(output()).toContain(
			"Keep the previous server and your original media",
		);
		expect(output()).toContain("Some checks failed!");
		expect(output()).not.toContain("All checks passed");
	});

	it("warns during a transfer and names the command that continues it", async () => {
		pds.missing = ["bafy1", "bafy2"];

		await runCommand(statusCommand, { rawArgs: [] });

		expect(output()).toContain("! 2 of 294 migrated blobs missing");
		expect(output()).toContain("Run 'pds migrate' to import missing blobs");
		expect(output()).toContain("All checks passed with warnings.");
		expect(exit).not.toHaveBeenCalled();
	});

	it("passes an active account whose imported media is all readable", async () => {
		pds.active = true;

		await runCommand(statusCommand, { rawArgs: [] });

		expect(output()).toContain("✓ All 294 migrated blobs imported");
		expect(output()).toContain("All checks passed!");
		expect(exit).not.toHaveBeenCalled();
	});
});
