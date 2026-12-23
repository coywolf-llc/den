import { afterEach, describe, expect, it, vi } from "vitest";
import { Secp256k1Keypair, verifySignature } from "@atproto/crypto";
import {
	pollMemberAppView,
	type MemberPoll,
	type MemberPollScope,
} from "../src/index";

const timeline = "app.bsky.feed.getTimeline";
const notifications = "app.bsky.notification.listNotifications";
const audience = "did:web:api.bsky.app";
const page: MemberPoll = { method: timeline, limit: 30, epoch: "grant-1" };
const allow = async () => true;

async function member(name: string) {
	const key = await Secp256k1Keypair.create({ exportable: true });
	return {
		MEMBER: { id: name, active: true, keyGeneration: 2, handleRevision: 1 },
		PDS_HOSTNAME: `${name}.test` as const,
		HANDLE: `${name}.example` as const,
		DID: `did:web:${name}.test` as const,
		SIGNING_KEY: Buffer.from(await key.export()).toString("hex"),
		SIGNING_KEY_PUBLIC: key.did().slice("did:key:".length),
		get ACCOUNT(): never {
			throw Error("Unexpected object access");
		},
		get AUTH_TOKEN(): never {
			throw Error("Unexpected account credential");
		},
	};
}

type Fixture = Awaited<ReturnType<typeof member>>;
function scope(
	row: Fixture,
	method: MemberPoll["method"] = timeline,
): MemberPollScope {
	return {
		id: row.MEMBER.id,
		did: row.DID,
		host: row.PDS_HOSTNAME,
		handle: row.HANDLE,
		handleRevision: 1,
		keyGeneration: 2,
		publicKey: row.SIGNING_KEY_PUBLIC,
		epoch: "grant-1",
		method,
		audience,
		repliesOnly: false,
	};
}

// Retain only validated request counts and unique IDs. Never echo a credential.
function observe(rows: Fixture[]) {
	const ids = new Set<string>();
	const seen: string[] = [];
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		const headers = new Headers(init.headers);
		expect([...headers.keys()]).toEqual(["authorization"]);
		expect(init.redirect).toBe("manual");
		expect(init.method).toBe("GET");
		expect(init).toHaveProperty("cache", "no-store");
		const auth = headers.get("authorization")!;
		expect(auth.startsWith("Bearer ")).toBe(true);
		const [head, payload, sig] = auth.slice(7).split(".") as [
			string,
			string,
			string,
		];
		const decode = (s: string) =>
			JSON.parse(Buffer.from(s, "base64url").toString());
		const claims = decode(payload);
		const row = rows.find((r) => r.DID === claims.iss)!;
		expect(decode(head).alg).toBe("ES256K");
		expect(claims.aud).toBe(audience);
		expect(claims.exp - claims.iat).toBe(60);
		expect(Math.abs(Date.now() / 1000 - claims.iat)).toBeLessThan(5);
		expect(!!claims.jti && !ids.has(claims.jti)).toBe(true);
		ids.add(claims.jti);
		const valid = await verifySignature(
			"did:key:" + row.SIGNING_KEY_PUBLIC,
			new Uint8Array(Buffer.from(head + "." + payload)),
			new Uint8Array(Buffer.from(sig, "base64url")),
			{ jwtAlg: "ES256K" },
		);
		expect(valid).toBe(true);
		expect(
			url.startsWith("https://api.bsky.app/xrpc/" + claims.lxm + "?"),
		).toBe(true);
		seen.push(row.MEMBER.id + " " + url);
		return Response.json({ member: row.MEMBER.id });
	});
	return { ids, seen };
}

describe("scheduled member AppView reads", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("signs concurrent reads for their own issuers and methods without touching an object", async () => {
		const [a, b] = await Promise.all([member("alice"), member("bob")]);
		const { ids, seen } = observe([a, b]);
		const results = await Promise.all(
			[a, b].flatMap((row) =>
				([timeline, notifications] as const).map(async (method) => {
					const response = await pollMemberAppView(
						row,
						{ ...page, method },
						async (current) => {
							expect(Object.isFrozen(current)).toBe(true);
							expect(current).toEqual(scope(row, method));
							return true;
						},
					);
					return response.json();
				}),
			),
		);
		expect(results).toEqual([
			{ member: "alice" },
			{ member: "alice" },
			{ member: "bob" },
			{ member: "bob" },
		]);
		await pollMemberAppView(a, page, allow);
		expect(ids.size).toBe(5);
		expect(seen).toContain(
			"alice https://api.bsky.app/xrpc/" + notifications + "?limit=30",
		);
		expect(seen).toContain(
			"bob https://api.bsky.app/xrpc/" + timeline + "?limit=30",
		);
	});

	it("encodes a cursor as one value and presents the reply restriction before signing", async () => {
		const a = await member("alice");
		const { seen } = observe([a]);
		await pollMemberAppView(
			a,
			{
				...page,
				method: notifications,
				repliesOnly: true,
				cursor: "a&limit=99#b",
			},
			async (current) => {
				expect(current).toEqual({
					...scope(a, notifications),
					repliesOnly: true,
				});
				return true;
			},
		);
		expect(seen).toEqual([
			"alice https://api.bsky.app/xrpc/" +
				notifications +
				"?limit=30&cursor=a%26limit%3D99%23b&reasons=reply",
		]);
	});

	it("checks the grant on every page and fails closed on revocation or an uncertain answer", async () => {
		const a = await member("alice");
		const { seen } = observe([a]);
		let active = true;
		const authorize = vi.fn(
			async (input: MemberPollScope) => active && input.epoch === "grant-1",
		);
		await pollMemberAppView(a, page, authorize);
		await expect(
			pollMemberAppView(a, { ...page, epoch: "grant-2" }, authorize),
		).rejects.toThrow();
		active = false;
		await expect(pollMemberAppView(a, page, authorize)).rejects.toThrow();
		expect(authorize).toHaveBeenCalledTimes(3);
		for (const answer of [null, undefined, 1, "true", {}]) {
			await expect(
				pollMemberAppView(a, page, async () => answer as boolean),
			).rejects.toThrow();
		}
		await expect(
			pollMemberAppView(a, page, async () => {
				throw Error("unavailable");
			}),
		).rejects.toThrow();
		expect(seen).toHaveLength(1);
	});

	it("never imports the signing key or sends a request after a refused approval", async () => {
		const a = await member("alice");
		const importKey = vi.spyOn(Secp256k1Keypair, "import");
		const remote = vi.fn();
		vi.stubGlobal("fetch", remote);
		await expect(pollMemberAppView(a, page, async () => false)).rejects.toThrow(
			"Poll refused",
		);
		expect(importKey.mock.calls.length).toBe(0);
		expect(remote.mock.calls.length).toBe(0);
	});

	it("holds the checked member, key and page fixed while the host verifies the grant", async () => {
		const a = await member("alice"),
			b = await member("bob");
		const input = { ...page };
		const { seen } = observe([a, b]);
		const selection = { ...a.MEMBER };
		const row = {
			MEMBER: selection,
			DID: a.DID,
			HANDLE: a.HANDLE,
			PDS_HOSTNAME: a.PDS_HOSTNAME,
			SIGNING_KEY: a.SIGNING_KEY,
			SIGNING_KEY_PUBLIC: a.SIGNING_KEY_PUBLIC,
		};
		await pollMemberAppView(row, input, async (current) => {
			expect(current).toEqual(scope(a));
			row.DID = b.DID;
			row.SIGNING_KEY = b.SIGNING_KEY;
			row.SIGNING_KEY_PUBLIC = b.SIGNING_KEY_PUBLIC;
			selection.id = "bob";
			input.method = notifications;
			input.limit = 1;
			return true;
		});
		expect(seen).toEqual([
			"alice https://api.bsky.app/xrpc/" + timeline + "?limit=30",
		]);
	});

	it("rejects invalid accounts and mismatched signing material before any service request", async () => {
		const a = await member("alice"),
			b = await member("bob");
		const remote = vi.fn();
		vi.stubGlobal("fetch", remote);
		const row = {
			MEMBER: a.MEMBER,
			DID: a.DID,
			HANDLE: a.HANDLE,
			PDS_HOSTNAME: a.PDS_HOSTNAME,
			SIGNING_KEY: a.SIGNING_KEY,
			SIGNING_KEY_PUBLIC: a.SIGNING_KEY_PUBLIC,
		};
		for (const patch of [
			{ active: false },
			{ id: "" },
			{ keyGeneration: 0 },
			{ handleRevision: -1 },
		]) {
			await expect(
				pollMemberAppView(
					{ ...row, MEMBER: { ...a.MEMBER, ...patch } },
					page,
					allow,
				),
			).rejects.toThrow();
		}
		for (const patch of [
			{ DID: "bad" },
			{ PDS_HOSTNAME: "a/B" },
			{ HANDLE: "bad" },
			{ SIGNING_KEY: b.SIGNING_KEY },
		]) {
			await expect(
				pollMemberAppView({ ...row, ...patch }, page, allow),
			).rejects.toThrow();
		}
		expect(remote.mock.calls.length).toBe(0);
	});

	it("admits only bounded timeline or notification requests", async () => {
		const a = await member("alice");
		const authorize = vi.fn(allow);
		const remote = vi.fn();
		vi.stubGlobal("fetch", remote);
		for (const patch of [
			{ method: "app.bsky.feed.post" },
			{ method: timeline + "?x" },
			{ method: 42 },
			{ limit: 0 },
			{ limit: 101 },
			{ limit: 1.2 },
			{ limit: "1" },
			{ cursor: 5 },
			{ cursor: "" },
			{ cursor: "a".repeat(2049) },
			{ epoch: "" },
			{ epoch: null },
			{ epoch: "x".repeat(129) },
			{ repliesOnly: true },
			{ method: notifications, repliesOnly: 1 },
		]) {
			await expect(
				pollMemberAppView(a, { ...page, ...patch } as MemberPoll, authorize),
			).rejects.toThrow();
		}
		expect(authorize).not.toHaveBeenCalled();
		expect(remote.mock.calls.length).toBe(0);
	});

	it("never follows a redirect or retries after a refusal or lost answer", async () => {
		const a = await member("alice");
		let count = 0;
		vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
			expect(init.redirect).toBe("manual");
			count++;
			if (count === 1) return Response.redirect("https://elsewhere.test/", 307);
			if (count === 2) return new Response(null, { status: 403 });
			throw Error("lost");
		});
		await expect(pollMemberAppView(a, page, allow)).rejects.toThrow("redirect");
		expect((await pollMemberAppView(a, page, allow)).status).toBe(403);
		await expect(pollMemberAppView(a, page, allow)).rejects.toThrow();
		expect(count).toBe(3);
	});
});
