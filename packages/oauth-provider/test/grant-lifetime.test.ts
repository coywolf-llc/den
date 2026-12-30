import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ATProtoOAuthProvider,
	generateAuthCode,
	InMemoryOAuthStorage,
} from "../src/index.js";
import { generateCodeChallenge, generateCodeVerifier } from "./helpers.js";

const issuer = "https://issuer.invalid";
const clientId = "https://client.invalid/metadata";
const redirectUri = "https://client.invalid/return";
const sub = "did:web:member.invalid";
const scope = "atproto";
const start = 1_800_000_000_123;
const hour = 3_600_000;
const end = start + 2 * hour;
type Answer = {
	access_token: string;
	refresh_token: string;
	expires_in: number;
	den_grant_expires_at_ms?: number;
};

function provider(storage: InMemoryOAuthStorage, maxGrantSeconds?: number) {
	return new ATProtoOAuthProvider({
		issuer,
		storage,
		maxGrantSeconds,
		dpopRequired: false,
	});
}

async function flow(seconds?: number) {
	const storage = new InMemoryOAuthStorage();
	const server = provider(storage, seconds);
	const code = generateAuthCode();
	const verifier = generateCodeVerifier();
	await storage.saveClient(clientId, {
		clientId,
		clientName: "Synthetic",
		redirectUris: [redirectUri],
		tokenEndpointAuthMethod: "none",
		cachedAt: start,
	});
	await storage.saveAuthCode(code, {
		clientId,
		redirectUri,
		sub,
		scope,
		expiresAt: start + 300_000,
		codeChallengeMethod: "S256",
		codeChallenge: await generateCodeChallenge(verifier),
	});
	function send(prior?: Answer, current = server) {
		const grant = prior
			? { grant_type: "refresh_token", refresh_token: prior.refresh_token }
			: {
					grant_type: "authorization_code",
					client_id: clientId,
					code,
					code_verifier: verifier,
					redirect_uri: redirectUri,
				};
		return current.handleToken(
			new Request(issuer + "/oauth/token", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					...grant,
					maxGrantSeconds: 99999,
					den_grant_expires_at_ms: 1,
				}),
			}),
		);
	}
	async function exchange(prior?: Answer, current = server) {
		const response = await send(prior, current);
		expect(response.status).toBe(200);
		return (await response.json()) as Answer;
	}
	async function access(answer: Answer, current = server) {
		return Boolean(
			await current.verifyAccessToken(
				new Request(issuer, {
					headers: { Authorization: "Bearer " + answer.access_token },
				}),
			),
		);
	}
	return { storage, send, exchange, access };
}

describe("fixed OAuth grant lifetime", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(start);
	});
	afterEach(() => vi.useRealTimers());

	it("refuses invalid host settings at construction", () => {
		for (const value of [
			0,
			-1,
			3599,
			3600.5,
			NaN,
			Infinity,
			Number.MAX_SAFE_INTEGER,
			"7200",
			null,
		]) {
			expect(() =>
				provider(new InMemoryOAuthStorage(), value as number),
			).toThrow(/maxGrantSeconds/);
		}
		expect(() => provider(new InMemoryOAuthStorage(), 3600)).not.toThrow();
	});

	it("persists the first issue time and never slides the end on rotation", async () => {
		const f = await flow(7200);
		const first = await f.exchange();
		expect(first.den_grant_expires_at_ms).toBe(end);
		expect(first.expires_in).toBe(3600);
		vi.setSystemTime(start + 12345);
		const next = await f.exchange(first);
		const row = await f.storage.getTokenByRefresh(next.refresh_token);
		expect(row?.refreshExpiresAt).toBe(end);
		expect(row?.issuedAt).toBe(start);
		expect(await f.access(first)).toBe(false);
	});

	it("returns the absolute end on renewal and only whole remaining seconds", async () => {
		const f = await flow(7200);
		const first = await f.exchange();
		vi.setSystemTime(end - 12_345);
		const next = await f.exchange(first);
		expect(next.den_grant_expires_at_ms).toBe(end);
		expect(next.expires_in).toBe(12);
		expect(
			(await f.storage.getTokenByAccess(next.access_token))?.accessExpiresAt,
		).toBe(end);
		vi.setSystemTime(end - 1);
		expect((await f.exchange(next)).expires_in).toBe(0);
	});

	it("includes time spent committing and refuses an answer that arrives at the end", async () => {
		const f = await flow(7200);
		const first = await f.exchange();
		vi.setSystemTime(end - 11_000);
		const commit = f.storage.commitGrant.bind(f.storage);
		vi.spyOn(f.storage, "commitGrant").mockImplementation(
			async (source, data) => {
				const committed = await commit(source, data);
				vi.setSystemTime(Date.now() + 5_500);
				return committed;
			},
		);
		const next = await f.exchange(first);
		expect(next.expires_in).toBe(5);
		expect((await f.send(next)).status).toBe(400);
	});

	it("refuses renewal at the exclusive end and afterwards", async () => {
		const f = await flow(7200);
		const first = await f.exchange();
		for (const now of [end, end + 1]) {
			vi.setSystemTime(now);
			const response = await f.send(first);
			expect(response.status).toBe(400);
			expect(((await response.json()) as { error: string }).error).toBe(
				"invalid_grant",
			);
		}
		// The old row may still be live when the host has shortened the grant.
		vi.setSystemTime(start);
		const longer = await flow(14400);
		const old = await longer.exchange();
		vi.setSystemTime(end + 1);
		const late = await longer.send(old, provider(longer.storage, 7200));
		expect(late.status).toBe(400);
	});

	it("refuses access at and past the end even with a stale store result", async () => {
		const f = await flow(7200);
		const first = await f.exchange();
		vi.setSystemTime(end - 500);
		const last = await f.exchange(first);
		expect(await f.access(last)).toBe(true);
		const row = (await f.storage.getTokenByAccess(last.access_token))!;
		vi.spyOn(f.storage, "getTokenByAccess").mockResolvedValue({
			...row,
			accessExpiresAt: end + hour,
		});
		vi.setSystemTime(end);
		expect(await f.access(last)).toBe(false);
		vi.setSystemTime(end + 1);
		expect(await f.access(last)).toBe(false);
	});

	it("keeps a shortened end when the setting is raised between two renewals", async () => {
		const f = await flow(14400);
		const first = await f.exchange();
		vi.setSystemTime(start + hour);
		const next = await f.exchange(first, provider(f.storage, 7200));
		expect(next.den_grant_expires_at_ms).toBe(end);
		vi.setSystemTime(start + hour + 500);
		const last = await f.exchange(next, provider(f.storage, 28800));
		expect(last.den_grant_expires_at_ms).toBe(end);
		expect(last.expires_in).toBe(3599);
		const disabled = provider(f.storage);
		const silent = await f.exchange(last, disabled);
		expect(silent).not.toHaveProperty("den_grant_expires_at_ms");
		vi.setSystemTime(end);
		expect(await f.access(silent, disabled)).toBe(false);
	});

	it("allows only one simultaneous replacement and cannot repeat a lost answer", async () => {
		const f = await flow(7200);
		const first = await f.exchange();
		// Hold both requests at the final write, after both verified the same live grant.
		const commit = f.storage.commitGrant.bind(f.storage);
		let release!: () => void;
		const ready = new Promise<void>((resolve) => {
			release = resolve;
		});
		let attempts = 0;
		vi.spyOn(f.storage, "commitGrant").mockImplementation(
			async (source, data) => {
				if (++attempts === 2) release();
				await ready;
				return commit(source, data);
			},
		);
		const results = await Promise.all([f.send(first), f.send(first)]);
		expect(attempts).toBe(2);
		expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
		expect((await f.send(first)).status).toBe(400);
	});

	it("requires fresh consent for rolling grants and enforces a newly shorter limit on access", async () => {
		for (const seconds of [undefined, 14400]) {
			const f = await flow(seconds);
			const first = await f.exchange();
			vi.setSystemTime(start + hour - 500);
			const next = await f.exchange(first);
			vi.setSystemTime(start + hour);
			const limited = provider(f.storage, 3600);
			expect(await f.access(next, limited)).toBe(false);
			expect((await f.send(next, limited)).status).toBe(400);
			vi.setSystemTime(start);
		}
	});

	it("preserves the exact rolling response and stored values without the setting", async () => {
		const f = await flow();
		let prior: Answer | undefined;
		for (const issuedAt of [start, start + hour, start + 90 * 24 * hour]) {
			vi.setSystemTime(issuedAt);
			const response = await f.send(prior);
			expect(response.status).toBe(200);
			const raw = await response.text();
			const current = JSON.parse(raw) as Answer;
			const { access_token: accessToken, refresh_token: refreshToken } =
				current;
			for (const value of [accessToken, refreshToken])
				expect(/^[a-zA-Z0-9_-]{43}$/.test(value)).toBe(true);
			expect(
				raw ===
					JSON.stringify({
						access_token: accessToken,
						token_type: "Bearer",
						expires_in: 3600,
						refresh_token: refreshToken,
						scope,
						sub,
					}),
			).toBe(true);
			const row = await f.storage.getTokenByAccess(accessToken);
			expect(
				JSON.stringify(row) ===
					JSON.stringify({
						accessToken,
						refreshToken,
						clientId,
						sub,
						scope,
						issuedAt,
						accessExpiresAt: issuedAt + hour,
						refreshExpiresAt: issuedAt + 90 * 24 * hour,
						revoked: false,
					}),
			).toBe(true);
			prior = current;
		}
	});
});
