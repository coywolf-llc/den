import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommand } from "citty";
import * as p from "@clack/prompts";
import { activateCommand } from "../../src/cli/commands/activate.js";

const DID = "did:plc:abc123";

const pds = vi.hoisted(() => ({
	missing: [] as string[],
	active: false,
	activateAccount: vi.fn(),
	emitIdentity: vi.fn(),
}));

vi.mock("@clack/prompts", () => ({
	intro: vi.fn(),
	outro: vi.fn(),
	note: vi.fn(),
	cancel: vi.fn(),
	confirm: vi.fn(async () => true),
	isCancel: vi.fn(() => false),
	spinner: () => ({ start: vi.fn(), stop: vi.fn(), message: vi.fn() }),
	log: {
		success: vi.fn(),
		error: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		step: vi.fn(),
	},
}));

// The handle and identity checks resolve over the network. Media is the
// check under test, so it stays real.
vi.mock("../../src/cli/utils/checks.js", async (original) => ({
	...(await original<typeof import("../../src/cli/utils/checks.js")>()),
	checkHandleResolution: async () => ({ ok: true, message: "resolves" }),
	checkDidDocument: async () => ({ ok: true, message: "points here" }),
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
				repoCommit: "bafyrepo",
				repoRev: "3krev",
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
		async activateAccount() {
			await pds.activateAccount();
			pds.active = true;
		}
		async getProfile() {
			return { displayName: "Alice" };
		}
		async requestCrawl() {
			return true;
		}
		async emitIdentity() {
			await pds.emitIdentity();
			return { seq: 1 };
		}
	},
}));

describe("pds activate", () => {
	let tempDir: string;
	let originalCwd: string;
	let previousExitCode: typeof process.exitCode;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(console, "log").mockImplementation(() => {});
		pds.missing = [];
		pds.active = false;
		previousExitCode = process.exitCode;
		originalCwd = process.cwd();
		tempDir = mkdtempSync(join(tmpdir(), "activate-test-"));
		writeFileSync(
			join(tempDir, "wrangler.jsonc"),
			JSON.stringify({
				name: "test-worker",
				vars: {
					PDS_HOSTNAME: "pds.example.com",
					DID,
					HANDLE: "alice.example.com",
				},
			}),
		);
		writeFileSync(join(tempDir, ".dev.vars"), "AUTH_TOKEN=token\n");
		process.chdir(tempDir);
	});

	afterEach(() => {
		process.exitCode = previousExitCode;
		process.chdir(originalCwd);
		rmSync(tempDir, { recursive: true, force: true });
		vi.restoreAllMocks();
	});

	it("closes as complete only when every check passed", async () => {
		await runCommand(activateCommand, { rawArgs: ["--yes"] });

		expect(pds.activateAccount).toHaveBeenCalledTimes(1);
		expect(pds.emitIdentity).toHaveBeenCalledTimes(1);
		expect(p.outro).toHaveBeenCalledWith("All set!");
		expect(process.exitCode).toBe(previousExitCode);
	});

	it("asks before it activates with imported media missing, and defaults to no", async () => {
		pds.missing = ["bafy1", "bafy2"];
		vi.mocked(p.confirm).mockResolvedValueOnce(false);
		const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
			throw new Error("exit " + code);
		});

		await expect(runCommand(activateCommand, { rawArgs: [] })).rejects.toThrow(
			"exit 0",
		);
		exit.mockRestore();

		expect(p.confirm).toHaveBeenCalledWith({
			message: "Proceed with activation anyway?",
			initialValue: false,
		});
		expect(pds.activateAccount).not.toHaveBeenCalled();
	});

	// The owner can still override the warning. The command must then say
	// what is open instead of closing as a finished migration.
	for (const rawArgs of [[], ["--yes"]]) {
		it(`reports missing media after an overridden activation (${rawArgs.join(" ") || "confirmed"})`, async () => {
			pds.missing = ["bafy1", "bafy2"];

			await runCommand(activateCommand, { rawArgs });

			expect(pds.activateAccount).toHaveBeenCalledTimes(1);
			expect(p.log.warn).toHaveBeenCalledWith(
				"2 imported media files are still missing from this PDS.",
			);
			expect(p.log.warn).toHaveBeenCalledWith(
				"Keep the previous server and your original media.",
			);
			expect(p.outro).toHaveBeenCalledWith(
				"Account activated with failed checks.",
			);
			expect(p.outro).not.toHaveBeenCalledWith("All set!");
			expect(pds.emitIdentity).not.toHaveBeenCalled();
			expect(process.exitCode).toBe(1);
		});
	}
});
