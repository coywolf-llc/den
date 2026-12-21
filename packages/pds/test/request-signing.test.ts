import { afterEach, describe, expect, it, vi } from "vitest";
import { Secp256k1Keypair, verifySignature } from "@atproto/crypto";
import type { PDSEnv } from "../src/types";
import { env, worker } from "./helpers";

const timeline = "app.bsky.feed.getTimeline";
const audience = "did:web:api.bsky.app";
const direct = `com.atproto.server.getServiceAuth?aud=${audience}&lxm=${timeline}`;
const space = "at:space/did:web:group.test/app.bsky.group/friends";
const delegate = `com.atproto.space.getDelegationToken?space=${encodeURIComponent(space)}`;

async function member(name: string): Promise<PDSEnv> {
	const key = await Secp256k1Keypair.create({ exportable: true });
	return {
		...env,
		PDS_HOSTNAME: `${name}.test`,
		HANDLE: `${name}.test`,
		DID: `did:web:${name}.test`,
		AUTH_TOKEN: crypto.randomUUID(),
		SIGNING_KEY: Buffer.from(await key.export()).toString("hex"),
		SIGNING_KEY_PUBLIC: key.did().slice("did:key:".length),
		get ACCOUNT(): never {
			throw new Error("Unexpected account lookup");
		},
	};
}

function request(account: PDSEnv, method: string, auth = account.AUTH_TOKEN) {
	return worker.fetch(
		new Request(`https://${account.PDS_HOSTNAME}/xrpc/${method}`, {
			headers: auth ? { Authorization: `Bearer ${auth}` } : {},
		}),
		account,
	);
}

// Echo only the service token to the local assertion. No external requests.
function mockService() {
	const remote = vi.fn(async (_url: string, init?: RequestInit) => {
		const auth = new Headers(init?.headers).get("authorization");
		return Response.json({ token: auth?.slice("Bearer ".length) ?? null });
	});
	vi.stubGlobal("fetch", remote);
	return remote;
}

function barrier() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

async function checkToken(account: PDSEnv, method: string) {
	const response = await request(account, method);
	expect(response.status).toBe(200);
	const { token } = (await response.json()) as { token: string };
	expect(typeof token).toBe("string");
	const [header, payload, sig] = token.split(".") as [string, string, string];
	const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
	expect(claims.iss).toBe(account.DID);
	if (method === delegate) {
		expect(claims.aud).toBe("did:web:group.test#atproto_pds");
		expect(claims.sub).toBe(space);
	} else {
		expect(claims.aud).toBe(audience);
		expect(claims.lxm).toBe(timeline);
	}
	const valid = await verifySignature(
		`did:key:${account.SIGNING_KEY_PUBLIC}`,
		new Uint8Array(Buffer.from(`${header}.${payload}`)),
		new Uint8Array(Buffer.from(sig, "base64url")),
		{ jwtAlg: "ES256K" },
	);
	expect(valid).toBe(true);
}

describe("service signing through the Worker entry", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("uses the dispatched account in both orders and during concurrent calls", async () => {
		const remote = mockService();
		const a = await member("alice");
		const b = await member("bob");
		for (const account of [a, b, a, b, a, b]) {
			await checkToken(account, timeline);
			await checkToken(account, direct);
		}
		await Promise.all(
			[a, b].flatMap((account) =>
				[timeline, direct].map((method) => checkToken(account, method)),
			),
		);
		expect(remote).toHaveBeenCalledTimes(8);
	});

	it("keeps an in-flight signature separate from a replacement key and a peer", async () => {
		const a = await member("alice");
		const b = await member("bob");
		const rotated = await member("alice");
		const entered = barrier();
		const release = barrier();
		const remote = mockService();
		const echo = remote.getMockImplementation()!;
		remote.mockImplementationOnce(async (url, init) => {
			entered.resolve();
			await release.promise;
			return echo(url, init);
		});
		const pending = checkToken(a, timeline);
		try {
			await Promise.race([entered.promise, pending]);
			await checkToken(rotated, timeline);
			await checkToken(b, timeline);
		} finally {
			release.resolve();
			await pending;
		}
	});

	it("keeps concurrent calls separate while key import is suspended", async () => {
		mockService();
		const a = await member("alice");
		const b = await member("bob");
		const entered = barrier();
		const release = barrier();
		const original = Secp256k1Keypair.import.bind(Secp256k1Keypair);
		const spy = vi
			.spyOn(Secp256k1Keypair, "import")
			.mockImplementationOnce(async (value, opts) => {
				entered.resolve();
				await release.promise;
				return original(value, opts);
			});
		const pending = checkToken(a, timeline);
		try {
			await Promise.race([entered.promise, pending]);
			expect(spy.mock.calls.length).toBe(1);
			await checkToken(b, direct);
			await checkToken(b, timeline);
		} finally {
			release.resolve();
			spy.mockRestore();
			await pending;
		}
	});

	it("rejects a callback after rotation or when delivered to another member", async () => {
		const remote = mockService();
		const a = await member("alice");
		const b = await member("bob");
		const rotated = await member("alice");
		const upload = "com.atproto.repo.uploadBlob";
		const issue = await request(
			a,
			`com.atproto.server.getServiceAuth?aud=did:web:${a.PDS_HOSTNAME}&lxm=${upload}`,
		);
		expect(issue.status).toBe(200);
		const { token } = (await issue.json()) as { token: string };
		for (const other of [b, rotated]) {
			const response = await worker.fetch(
				new Request(`https://${other.PDS_HOSTNAME}/xrpc/${upload}`, {
					method: "POST",
					headers: { Authorization: `Bearer ${token}` },
				}),
				other,
			);
			expect(response.status).toBe(401);
		}
		expect(remote).toHaveBeenCalledTimes(0);
	});

	it("recovers after a failed import without retaining the failed key", async () => {
		const remote = mockService();
		const a = await member("alice");
		const original = a.SIGNING_KEY;
		a.SIGNING_KEY = "invalid";
		for (const method of [timeline, direct]) {
			const response = await request(a, method);
			expect(response.status).toBe(502);
			expect((await response.text()).includes(a.SIGNING_KEY)).toBe(false);
		}
		expect(remote).toHaveBeenCalledTimes(0);
		a.SIGNING_KEY = original;
		await checkToken(a, timeline);
		await checkToken(a, direct);
	});

	it("refuses a mismatched signing pair before issuing or forwarding a token", async () => {
		const remote = mockService();
		const a = await member("alice");
		const b = await member("bob");
		a.SIGNING_KEY_PUBLIC = b.SIGNING_KEY_PUBLIC;
		for (const method of [timeline, direct]) {
			const response = await request(a, method);
			expect(response.status).toBe(502);
			expect(await response.json()).toEqual({
				error: "ServiceUnavailable",
				message: "Could not authorize service request",
			});
		}
		expect(remote).toHaveBeenCalledTimes(0);
		await checkToken(b, timeline);
	});

	it("leaves anonymous reads unsigned and rejects another member's credentials", async () => {
		const remote = mockService();
		const a = await member("alice");
		const b = await member("bob");
		for (const method of [timeline, direct]) {
			expect((await request(a, method, b.AUTH_TOKEN)).status).toBe(401);
		}
		expect(remote).toHaveBeenCalledTimes(0);
		const response = await request(b, timeline, "");
		expect(response.status).toBe(200);
		expect(((await response.json()) as { token: unknown }).token === null).toBe(
			true,
		);
	});

	it("uses the request's space operator and binding availability", async () => {
		const remote = mockService();
		const a = await member("alice");
		const b = await member("bob");
		await checkToken(a, delegate);
		expect((await request(b, delegate, a.AUTH_TOKEN)).status).toBe(401);
		await checkToken(b, delegate);
		a.SPACES = undefined;
		expect((await request(a, delegate)).status).toBe(503);
		expect(remote).toHaveBeenCalledTimes(0);
	});

	it("rejects incomplete account bindings before dispatch", async () => {
		const remote = mockService();
		for (const key of ["DID", "HANDLE", "SIGNING_KEY", "JWT_SECRET"] as const) {
			const a = await member("alice");
			a[key] = "";
			expect((await request(a, timeline)).status).toBe(503);
		}
		expect(remote).toHaveBeenCalledTimes(0);
	});
});
