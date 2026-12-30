import { createExecutionContext, evictDurableObject } from "cloudflare:test";
import {
	generateAuthCode,
	generateRandomToken,
	parseScope,
} from "@coywolf/den-oauth-provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Secp256k1Keypair } from "@atproto/crypto";
import { verifyServiceJwt } from "../src/service-auth";
import {
	fetchMember,
	registerMemberGrant,
	retireMemberGrant,
} from "../src/index";
import { env, runInDurableObject, worker } from "./helpers";
import { grantMember, slots } from "./fixtures/pds-worker/members";
import { getProvider } from "../src/oauth";

import {
	account,
	approval,
	clientId,
	identity,
	member,
	redirectUri,
	retire,
	type Tokens,
} from "./member-approval";

const peer = slots(env)[0]!;

async function available(data: Tokens, expected: boolean, row = member) {
	using state = await account(row).authStore();
	expect(Boolean(await state.getTokenByAccess(data.access_token))).toBe(
		expected,
	);
	expect(Boolean(await state.getTokenByRefresh(data.refresh_token))).toBe(
		expected,
	);
}

describe("fixed OAuth grant lifetime", () => {
	const a = grantMember(member);
	const b = grantMember(peer);
	afterEach(() => vi.useRealTimers());

	it("retains the first end after object eviction between renewals", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = Date.now();
		const flow = await approval(a);
		const receipt = await flow.register();
		const first = await flow.exchange();
		expect(first.den_grant_expires_at_ms).toBe(start + 3_600_000);
		vi.setSystemTime(start + 5_000);
		const second = await flow.exchange(first);
		await evictDurableObject(account(a));
		vi.setSystemTime(start + 35_000);
		const third = await flow.exchange(second);
		expect(third.den_grant_expires_at_ms).toBe(first.den_grant_expires_at_ms);
		expect(third.expires_in).toBe(3565);
		expect(await retire(receipt, a)).toBe("tokens");
	});

	it("allows one winner for two member renewals and retires a lost result", async () => {
		const flow = await approval(a);
		const receipt = await flow.register();
		const first = await flow.exchange();
		const results = await Promise.all([flow.send(first), flow.send(first)]);
		expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
		expect((await flow.send(first)).status).toBe(400);
		expect(await retire(receipt, a)).toBe("tokens");
		await available(await results.find((r) => r.ok)!.json<Tokens>(), false, a);
	});

	it("keeps the second member connected at the first member's end", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = Date.now();
		const [left, right] = await Promise.all([approval(a), approval(b)]);
		const [one, two] = await Promise.all([left.exchange(), right.exchange()]);
		expect(two.den_grant_expires_at_ms).toBe(start + 10_800_000);
		vi.setSystemTime(start + 3_599_000);
		const [last, live] = await Promise.all([
			left.exchange(one),
			right.exchange(two),
		]);
		expect((await left.userinfo(last)).status).toBe(200);
		vi.setSystemTime(start + 3_600_000);
		const expired = await left.userinfo(last);
		expect(expired.status).toBe(401);
		expect((await expired.json<{ error: string }>()).error).toBe(
			"invalid_token",
		);
		expect((await right.userinfo(live)).status).toBe(200);
	});

	it("uses the standalone provider setting and rejects invalid or inconsistent bindings", async () => {
		const flow = await approval(a);
		using store = await account(a).authStore();
		const standalone = {
			...env,
			PDS_HOSTNAME: a.PDS_HOSTNAME,
			OAUTH_MAX_GRANT_SECONDS: 7200,
		};
		const provider = getProvider(standalone, store);
		const response = await provider.handleToken(await flow.request());
		expect(response.status).toBe(200);
		const answer = await response.json<Tokens>();
		const data = await store.getTokenByRefresh(answer.refresh_token);
		expect(answer.den_grant_expires_at_ms).toBe(data!.issuedAt + 7_200_000);
		const request = new Request(
			"https://" + a.PDS_HOSTNAME + "/.well-known/oauth-authorization-server",
		);
		expect(
			(
				await worker.fetch(request, {
					...standalone,
					OAUTH_MAX_GRANT_SECONDS: 0,
				})
			).status,
		).toBe(503);
		expect(
			(
				await fetchMember(
					request,
					{ ...a, OAUTH_MAX_GRANT_SECONDS: 7200 },
					createExecutionContext(),
				)
			).status,
		).toBe(503);
	});
});

describe("private member grant lifecycle", () => {
	it("registers exactly once with the configured owner and the exact approval", async () => {
		const { pending } = await approval();
		for (const change of [
			{ clientId: clientId + "/other" },
			{ redirectUri: redirectUri + "/other" },
			{ code: generateAuthCode() },
			{ verifier: generateRandomToken() },
			{ dpopJkt: "" },
		]) {
			expect(
				await registerMemberGrant(member, { ...pending, ...change }),
			).toBeNull();
		}
		expect(await registerMemberGrant(peer, pending)).toBeNull();
		await expect(
			registerMemberGrant({ ...member, DID: peer.DID }, pending),
		).rejects.toThrow("Member unavailable");
		await expect(
			registerMemberGrant(
				{ ...member, PDS_HOSTNAME: peer.PDS_HOSTNAME },
				pending,
			),
		).rejects.toThrow("Member unavailable");
		const ids = await Promise.all([
			registerMemberGrant(member, pending),
			registerMemberGrant(member, pending),
		]);
		expect(ids.filter(Boolean)).toHaveLength(1);
		const receipt = ids.find(Boolean)!;
		expect(await retire(receipt, peer)).toBe("absent");
		expect(await retireMemberGrant(member, clientId + "/other", receipt)).toBe(
			"absent",
		);
		expect(await retire(generateRandomToken())).toBe("absent");
		expect(await retire(receipt)).toBe("pending");
		expect(await retire(receipt)).toBe("absent");
		using store = await account().authStore();
		expect(await store.getAuthCode(pending.code)).toBeNull();
	});

	it("rejects a different proof key and consumes the approval only once", async () => {
		const first = await approval();
		const receipt = await registerMemberGrant(member, {
			...first.pending,
			dpopJkt: (await identity()).dpopJkt,
		});
		expect((await first.send()).status).toBe(400);
		using store = await account().authStore();
		expect(await store.getAuthCode(first.pending.code)).toBeNull();
		expect(await retire(receipt!)).toBe("pending");
	});

	it("retires a rotated successor across eviction while preserving the same client and key on other connections", async () => {
		const key = identity();
		const first = await approval(member, key);
		const receipt = await first.register();
		const old = await first.exchange();
		const second = await first.exchange(old);
		const newest = await first.exchange(second);
		const other = await approval(member, key);
		const otherId = await other.register();
		const sibling = await other.exchange();
		const remote = await (await approval(peer, key)).exchange();
		await evictDurableObject(account());
		await available(old, false);
		await available(second, false);
		await available(newest, true);
		expect(await retire(receipt)).toBe("tokens");
		await available(newest, false);
		expect((await first.send(newest)).status).toBe(400);
		const fresh = await (await approval(member, key)).exchange();
		expect(await retire(receipt)).toBe("absent");
		await available(fresh, true);
		await available(sibling, true);
		await available(remote, true, peer);
		expect(await retire(otherId)).toBe("tokens");
	});

	for (const refresh of [false, true]) {
		const kind = refresh ? "refresh" : "code";
		it(
			"does not publish a " +
				kind +
				" result after retirement during verification",
			async () => {
				const pending = await approval();
				const receipt = await pending.register();
				const prior = refresh ? await pending.exchange() : undefined;
				await pending.interrupt(receipt, prior);
				if (prior) await available(prior, false);
				expect(await retire(receipt)).toBe("absent");
				expect((await pending.send(prior)).status).toBe(400);
			},
		);

		it(
			"leaves no live " +
				kind +
				" result when a token request races retirement",
			async () => {
				const current = await approval();
				const receipt = await current.register();
				const prior = refresh ? await current.exchange() : undefined;
				const [response, status] = await Promise.all([
					current.send(prior),
					retire(receipt),
				]);
				expect(["pending", "tokens"]).toContain(status);
				expect([200, 400]).toContain(response.status);
				if (response.ok) await available(await response.json<Tokens>(), false);
				if (prior) await available(prior, false);
				expect(await retire(receipt)).toBe("absent");
			},
		);
	}

	it("allows one winner per code and per refresh through concurrent HTTP requests", async () => {
		const flow = await approval();
		const id = await flow.register();
		async function race(prior?: Tokens) {
			const result = await Promise.all([
				flow.send(prior),
				flow.send(prior),
				flow.send(prior),
			]);
			expect(result.map((r) => r.status).sort()).toEqual([200, 400, 400]);
			return result.find((r) => r.ok)!.json<Tokens>();
		}
		const first = await race();
		const last = await race(first);
		await available(first, false);
		await available(last, true);
		expect(await retire(id)).toBe("tokens");
		await available(last, false);
	});

	it("stops tracked issuance and rotation on a deactivated member while allowing cleanup", async () => {
		const early = await approval(),
			active = await approval(),
			late = await approval();
		const first = await early.register(),
			second = await active.register();
		const tokens = await active.exchange();
		await runInDurableObject(account(), async (instance) => {
			await (await instance.getStorage()).setActive(false);
		});
		try {
			expect(await registerMemberGrant(member, late.pending)).toBeNull();
			expect((await early.send()).status).toBe(400);
			expect((await active.send(tokens)).status).toBe(400);
			expect(await retire(first)).toBe("pending");
			expect(await retire(second)).toBe("tokens");
		} finally {
			await runInDurableObject(account(), async (instance) => {
				await (await instance.getStorage()).setActive(true);
			});
		}
		await available(tokens, false);
	});

	it("keeps a claimed code unavailable but still removable if issuance rolls back", async () => {
		const flow = await approval();
		const receipt = await flow.register();
		await runInDurableObject(account(), async (instance, ctx) => {
			const storage = await instance.authStore();
			const code = flow.pending.code;
			const source = await storage.getAuthCode(code, true);
			expect(Boolean(source)).toBe(true);
			ctx.storage.sql.exec(
				"CREATE TRIGGER fail_issue BEFORE INSERT ON oauth_tokens BEGIN SELECT RAISE(ABORT, 'synthetic interruption'); END",
			);
			const accessToken = generateRandomToken(),
				refreshToken = generateRandomToken();
			try {
				await expect(
					storage.commitGrant(
						{ code },
						{
							accessToken,
							refreshToken,
							clientId,
							sub: member.DID,
							scope: "atproto",
							dpopJkt: flow.pending.dpopJkt,
							issuedAt: Date.now(),
							accessExpiresAt: Date.now() + 60000,
							refreshExpiresAt: Date.now() + 120000,
						},
					),
				).rejects.toThrow("synthetic interruption");
			} finally {
				ctx.storage.sql.exec("DROP TRIGGER fail_issue");
			}
			expect(await storage.getAuthCode(code, true)).toBeNull();
			expect(await storage.getTokenByAccess(accessToken)).toBeNull();
			expect(await storage.getTokenByRefresh(refreshToken)).toBeNull();
		});
		expect(await retire(receipt)).toBe("pending");
	});

	it("prunes tracking data with the code or token and cannot retire later grants", async () => {
		const pending = await approval();
		const active = await approval();
		const a = await pending.register(),
			b = await active.register();
		const tokens = await active.exchange();
		await runInDurableObject(account(), async (instance, ctx) => {
			ctx.storage.sql.exec(
				"UPDATE oauth_auth_codes SET expires_at=0 WHERE code=?",
				pending.pending.code,
			);
			ctx.storage.sql.exec(
				"UPDATE oauth_tokens SET refresh_expires_at=0 WHERE access_token=?",
				tokens.access_token,
			);
			(await instance.authStore()).cleanup();
		});
		expect(await retire(a)).toBe("absent");
		expect(await retire(b)).toBe("absent");
		await available(tokens, false);
	});
});

const appView = "did:web:api.bsky.app#bsky_appview";
const chat = "did:web:api.bsky.chat#bsky_chat";
const reads = [
	["app.bsky.notification.listNotifications", appView],
	["app.bsky.feed.getTimeline", appView],
	["chat.bsky.convo.getLog", chat],
	["chat.bsky.convo.getConvoAvailability", chat],
] as const;

describe("single RPC member grants", () => {
	const a = grantMember(slots(env)[1]!);
	const b = grantMember(slots(env)[2]!);
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});
	for (const [method, service] of reads) {
		const audience = service.split("#")[0]!;
		const scope = `atproto rpc:${method}?aud=${service.replace("#", "%23")}`;
		const direct = (lxm: string, aud = audience) =>
			"/xrpc/com.atproto.server.getServiceAuth?" +
			new URLSearchParams({ aud, lxm });
		const proxy = "/xrpc/" + method;
		const other = reads.find(
			([name, aud]) => name !== method && aud === service,
		)![0];
		const write =
			service === chat
				? "chat.bsky.convo.sendMessage"
				: "app.bsky.notification.updateSeen";

		it(
			method +
				" permits only the approved read through issue, renewal and retirement",
			async () => {
				parseScope(scope);
				const flow = await approval(a, identity(), scope);
				const receipt = await flow.register();
				const sent: string[] = [];
				vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
					if (String(url) === "https://other.invalid/.well-known/did.json")
						return Response.json({
							id: "did:web:other.invalid",
							"@context": ["https://www.w3.org/ns/did/v1"],
							service: [
								{
									id: "#other",
									type: "AtprotoAppView",
									serviceEndpoint: "https://other.invalid",
								},
							],
						});
					sent.push(url);
					return Response.json({
						token: new Headers(init.headers).get("authorization")?.slice(7),
					});
				});
				async function exact(tokens: Tokens) {
					for (const path of [direct(method), proxy]) {
						const res = await flow.resource(tokens, path);
						expect(res.status).toBe(200);
						const { token } = await res.json<{ token: string }>();
						const claims = await verifyServiceJwt(token, a, audience, a.DID);
						expect(claims.lxm).toBe(method);
					}
				}
				const first = await flow.exchange();
				await exact(first);
				const renewed = await flow.exchange(first);
				await exact(renewed);
				for (const path of [
					direct(other),
					direct(method, "did:web:other.invalid"),
					direct(method, audience + "#other"),
					direct(write),
					direct("*"),
					direct(""),
					direct(method, "*"),
					"/xrpc/" + other,
					"/xrpc/*",
				]) {
					expect
						.soft((await flow.resource(renewed, path)).status, path)
						.toBe(403);
				}
				expect
					.soft(
						(
							await flow.resource(
								renewed,
								proxy,
								a,
								undefined,
								"did:web:other.invalid#other",
							)
						).status,
						"proxy audience",
					)
					.toBe(403);
				expect
					.soft(
						(await flow.resource(renewed, "/xrpc/" + write, a, {})).status,
						"service write",
					)
					.toBe(403);
				expect
					.soft(
						(
							await flow.resource(
								renewed,
								"/xrpc/com.atproto.repo.createRecord",
								a,
								{
									repo: a.DID,
									collection: "app.bsky.feed.post",
									record: { text: "test", createdAt: new Date().toISOString() },
								},
							)
						).status,
						"record write",
					)
					.toBe(403);
				for (const path of [direct(method), proxy]) {
					expect((await flow.resource(first, path)).status).toBe(401);
					expect((await flow.resource(renewed, path, b)).status).toBe(401);
				}
				expect(await retire(receipt, a)).toBe("tokens");
				for (const path of [direct(method), proxy])
					expect((await flow.resource(renewed, path)).status).toBe(401);
				expect((await flow.send(renewed)).status).toBe(400);
				expect(sent).toEqual(
					Array(2).fill("https://" + audience.slice(8) + proxy),
				);
			},
		);

		it(
			method + " withholds a signature if the grant retires during signing",
			async () => {
				const flow = await approval(a, identity(), scope);
				const receipt = await flow.register();
				const tokens = await flow.exchange();
				const sign = Secp256k1Keypair.prototype.sign;
				let retired = false;
				vi.spyOn(Secp256k1Keypair.prototype, "sign").mockImplementationOnce(
					async function (this: Secp256k1Keypair, bytes) {
						const result = await sign.call(this, bytes);
						retired = (await retire(receipt, a)) === "tokens";
						return result;
					},
				);
				const res = await flow.resource(tokens, direct(method));
				expect(retired).toBe(true);
				expect(res.status).toBe(401);
			},
		);
	}
});
