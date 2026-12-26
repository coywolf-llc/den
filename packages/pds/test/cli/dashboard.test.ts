import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { runCommand } from "citty";
import { dashboardCommand } from "../../src/cli/commands/dashboard.js";

const DID = "did:web:pds.example.com";

const pds = vi.hoisted(() => ({
	active: false,
	// Pages of missing content IDs, or an error the media check throws.
	pages: [[]] as string[][],
	failure: null as Error | null,
	hold: null as Promise<void> | null,
	reads: 0,
	activateAccount: vi.fn(),
}));

// Identity checks resolve over the network. The media check stays real.
vi.mock("../../src/cli/utils/checks.js", async (original) => ({
	...(await original<typeof import("../../src/cli/utils/checks.js")>()),
	checkDidResolution: async () => ({ ok: true, pdsEndpoint: null }),
	checkHandleResolutionDetailed: async () => ({ ok: true, methods: ["dns"] }),
}));

vi.mock("../../src/cli/utils/pds-client.js", () => ({
	PDSClient: class {
		async healthCheck() {
			return true;
		}
		async getAccountStatus() {
			return { active: pds.active };
		}
		async listMissingBlobs(_limit?: number, cursor?: string) {
			pds.reads++;
			if (pds.hold) await pds.hold;
			if (pds.failure) throw pds.failure;
			const page = Number(cursor ?? 0);
			return {
				blobs: pds.pages[page]!.map((cid) => ({ cid, recordUri: "at://" })),
				...(page + 1 < pds.pages.length && { cursor: String(page + 1) }),
			};
		}
		async activateAccount() {
			await pds.activateAccount();
			pds.active = true;
		}
		async listRepos() {
			return { repos: [] };
		}
		async describeRepo() {
			return { collections: [] };
		}
		async getFirehoseStatus() {
			return { subscribers: [], latestSeq: 1 };
		}
		async listNotifications() {
			return { notifications: [] };
		}
		async getAllRelayHostStatus() {
			return [];
		}
	},
}));

describe("pds dashboard activation", () => {
	let tempDir: string;
	let originalCwd: string;
	let frame: string;
	const stdin = process.stdin as unknown as Record<string, unknown>;
	let listeners: [NodeJS.EventEmitter, string, unknown[]][];
	const saved = { isTTY: stdin.isTTY, setRawMode: stdin.setRawMode };

	// Send one key as the terminal does, then let the handler settle.
	const press = async (key: string) => {
		process.stdin.emit("data", key);
		await vi.advanceTimersByTimeAsync(0);
	};
	// The bottom of the screen: the warning line and the footer.
	const footer = () => {
		const lines = stripVTControlCharacters(frame)
			.split("\n")
			.map((line) => line.trimEnd())
			.slice(-6);
		// A longer line would wrap and scroll the dashboard.
		for (const line of lines) expect(line.length).toBeLessThanOrEqual(80);
		return lines.join("\n");
	};

	beforeEach(async () => {
		vi.useFakeTimers();
		vi.stubGlobal("WebSocket", undefined);
		pds.active = false;
		pds.pages = [[]];
		pds.failure = null;
		pds.hold = null;
		pds.reads = 0;
		pds.activateAccount.mockReset();
		vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
			if (String(chunk).startsWith("\x1b[H")) frame = String(chunk).slice(3);
			return true;
		});
		vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
		stdin.isTTY = true;
		stdin.setRawMode = vi.fn();
		vi.spyOn(process.stdin, "resume").mockReturnValue(process.stdin);
		vi.spyOn(process.stdin, "setEncoding").mockReturnValue(process.stdin);
		originalCwd = process.cwd();
		tempDir = mkdtempSync(join(tmpdir(), "dashboard-test-"));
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
		listeners = (
			[
				[process.stdin, "data"],
				[process.stdout, "resize"],
				[process, "SIGINT"],
				[process, "SIGTERM"],
			] as [NodeJS.EventEmitter, string][]
		).map(([emitter, event]) => [emitter, event, emitter.listeners(event)]);
		await runCommand(dashboardCommand, { rawArgs: [] });
	});

	afterEach(async () => {
		// Quit as the owner does, which clears the dashboard's timers.
		await press("q");
		for (const [emitter, event, before] of listeners)
			for (const listener of emitter.listeners(event))
				if (!before.includes(listener))
					emitter.off(event, listener as () => void);
		Object.assign(stdin, saved);
		process.chdir(originalCwd);
		rmSync(tempDir, { recursive: true, force: true });
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("reads no media until the owner asks to activate", async () => {
		await vi.advanceTimersByTimeAsync(60_000);
		expect(footer()).toContain("[a] activate");
		expect(pds.reads).toBe(0);
	});

	it("activates on the second press when no imported media is missing", async () => {
		await press("a");
		expect(footer()).toContain("Press [a] again to activate");
		expect(pds.activateAccount).not.toHaveBeenCalled();

		await press("a");
		expect(pds.activateAccount).toHaveBeenCalledTimes(1);
		expect(footer()).toContain("✓ Account activated");
		expect(footer()).not.toContain("missing");
	});

	it("warns and asks when media is missing on any page, and stops by default", async () => {
		pds.pages = [[], ["bafy1"], ["bafy1", "bafy2"]];

		await press("a");
		expect(footer()).toContain(
			"2 media files missing. Keep the previous server and original media.",
		);
		expect(footer()).toContain("Activate anyway? [y/N]");

		// Pressing [a] again does not answer the question.
		await press("a");
		expect(pds.activateAccount).not.toHaveBeenCalled();
		expect(footer()).toContain("Not activated. Run 'pds migrate' first.");
		expect(footer()).not.toContain("media files missing");

		// Nor does an answer that arrives after the question is gone.
		await press("y");
		expect(pds.activateAccount).not.toHaveBeenCalled();
	});

	it("lets the owner continue, and does not report a clean activation", async () => {
		pds.pages = [["bafy1"]];

		await press("a");
		await press("y");

		expect(pds.activateAccount).toHaveBeenCalledTimes(1);
		expect(footer()).toContain("Activated with a warning");
		expect(footer()).not.toContain("✓ Account activated");
		// The warning stays after the message is gone.
		await vi.advanceTimersByTimeAsync(20_000);
		expect(footer()).toContain("[r] crawl");
		expect(footer()).toContain("1 media file missing. Keep the previous");
	});

	it("asks as well when the media check itself fails", async () => {
		pds.failure = new Error("Storage unavailable");

		await press("a");
		expect(footer()).toContain("Could not check media: Storage unavailable");
		expect(footer()).toContain("Activate anyway? [y/N]");
		await press("n");
		expect(pds.activateAccount).not.toHaveBeenCalled();
	});

	it("ignores further keys while the media is being read", async () => {
		pds.pages = [["bafy1"]];
		let finish!: () => void;
		pds.hold = new Promise((resolve) => (finish = resolve));

		await press("a");
		await press("a");
		await press("y");
		// The message stays for as long as the check takes.
		await vi.advanceTimersByTimeAsync(120_000);
		expect(footer()).toContain("Checking imported media…");
		expect(pds.reads).toBe(1);

		finish();
		await vi.advanceTimersByTimeAsync(0);
		expect(footer()).toContain("Activate anyway? [y/N]");
		expect(pds.activateAccount).not.toHaveBeenCalled();
	});

	it("withdraws an unanswered question", async () => {
		pds.pages = [["bafy1"]];

		await press("a");
		await vi.advanceTimersByTimeAsync(30_000);
		expect(footer()).not.toContain("Activate anyway?");
		expect(footer()).not.toContain("missing");
		await press("y");
		expect(pds.activateAccount).not.toHaveBeenCalled();
	});

	it("does not ask when the account became active during the check", async () => {
		pds.pages = [["bafy1"]];
		let finish!: () => void;
		pds.hold = new Promise((resolve) => (finish = resolve));

		await press("a");
		pds.active = true;
		await vi.advanceTimersByTimeAsync(30_000);
		finish();
		await vi.advanceTimersByTimeAsync(0);

		expect(footer()).toContain("Already active");
		expect(footer()).toContain("1 media file missing.");
		await press("y");
		expect(pds.activateAccount).not.toHaveBeenCalled();
	});
});
