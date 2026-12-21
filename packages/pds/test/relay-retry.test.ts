import { evictDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runInDurableObject } from "./helpers";
import { relayFixture } from "./relay-fixture";
import { retryRelay } from "../src/index";
import { pokeRelaysIfUnheard } from "../src/relay";

const relay = "https://relay.invalid";
const other = "https://second.invalid";
const minute = 60_000;

describe("account-owned relay retry", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("keeps a 90-minute provider deadline after eviction on both paths", async () => {
		const { env, account } = relayFixture();
		const send = vi.fn(
			async () =>
				new Response(null, { status: 429, headers: { "Retry-After": "5400" } }),
		);
		vi.stubGlobal("fetch", send);
		const start = Date.now();
		const time = vi.spyOn(Date, "now").mockReturnValue(start);
		await pokeRelaysIfUnheard(env, account());
		expect(send).toHaveBeenCalledTimes(1);
		await evictDurableObject(account());
		time.mockReturnValue(start + 60 * minute);
		await pokeRelaysIfUnheard(env, account());
		expect(send).toHaveBeenCalledTimes(1);
		expect(await retryRelay(env, relay)).toEqual({
			state: "waiting",
			nextAt: start + 90 * minute,
		});
		time.mockReturnValue(start + 90 * minute);
		expect((await retryRelay(env, relay)).state).toBe("requested");
		expect(send).toHaveBeenCalledTimes(2);
	});

	it("can ask for a missing relay with a hibernated independent reader still connected", async () => {
		const { env, account } = relayFixture();
		const send = vi.fn(async () => new Response(null, { status: 202 }));
		vi.stubGlobal("fetch", send);
		const response = await account().fetch(
			"https://pds.test/xrpc/com.atproto.sync.subscribeRepos",
			{ headers: { Upgrade: "websocket" } },
		);
		const reader = response.webSocket!;
		reader.accept();
		try {
			await evictDurableObject(account());
			expect((await account().getFirehoseStatus()).subscribers).toHaveLength(1);
			await pokeRelaysIfUnheard(env, account());
			expect(send).not.toHaveBeenCalled();
			expect(await retryRelay(env, relay)).toMatchObject({
				state: "requested",
				status: 202,
			});
			expect(send).toHaveBeenCalledExactlyOnceWith(
				relay + "/xrpc/com.atproto.sync.requestCrawl",
				expect.objectContaining({
					method: "POST",
					redirect: "manual",
					body: JSON.stringify({ hostname: env.PDS_HOSTNAME }),
				}),
			);
			expect((await account().getFirehoseStatus()).subscribers).toHaveLength(1);
		} finally {
			reader.close(1000);
		}
	});

	it("does not turn occasional passive probes into a long recovery backoff", async () => {
		const { env, account } = relayFixture();
		const now = Date.now();
		const time = vi.spyOn(Date, "now");
		const send = vi.fn(async () => new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", send);
		for (let i = 0; i < 5; i++) {
			time.mockReturnValue(now + i * 60 * minute);
			await pokeRelaysIfUnheard(env, account());
		}
		expect(send).toHaveBeenCalledTimes(5);
		time.mockReturnValue(now + 241 * minute);
		expect((await retryRelay(env, relay)).state).toBe("requested");
	});

	it("collapses duplicate relay origins and ignores disabled configurations", async () => {
		const { env, account } = relayFixture(relay + ", " + relay + "/, disabled");
		const send = vi.fn(async () => new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", send);
		await pokeRelaysIfUnheard({ ...env, RELAYS: "disabled" }, account());
		expect(send).not.toHaveBeenCalled();
		await pokeRelaysIfUnheard(env, account());
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("leaves redirects at the configured origin in the Workers runtime", async () => {
		const { env } = relayFixture();
		const send = vi.fn(async (url: string, init: RequestInit) => {
			const request = new Request(url, init);
			expect(request.redirect).toBe("manual");
			return new Response(null, {
				status: 307,
				headers: { Location: other, "Retry-After": "300" },
			});
		});
		vi.stubGlobal("fetch", send);
		const now = Date.now();
		vi.spyOn(Date, "now").mockReturnValue(now);
		expect(await retryRelay(env, relay)).toEqual({
			state: "requested",
			status: 307,
			nextAt: now + 5 * minute,
		});
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("keeps five account budgets independent on two configured origins", async () => {
		const fixtures = Array.from({ length: 5 }, () =>
			relayFixture(relay + "," + other),
		);
		const now = Math.floor(Date.now() / 1000) * 1000;
		vi.spyOn(Date, "now").mockReturnValue(now);
		const date = new Date(now + 2 * minute).toUTCString();
		const send = vi.fn(async (url: string) =>
			url.startsWith(other + "/")
				? new Response(null, { status: 503, headers: { "Retry-After": date } })
				: new Response(null, { status: 200 }),
		);
		vi.stubGlobal("fetch", send);
		await Promise.all(
			fixtures.map(({ env, account }) => pokeRelaysIfUnheard(env, account())),
		);
		expect(send).toHaveBeenCalledTimes(10);
		for (const { env } of fixtures.reverse()) {
			expect(await retryRelay(env, other)).toEqual({
				state: "waiting",
				nextAt: now + 2 * minute,
			});
			expect(await retryRelay(env, relay)).toEqual({
				state: "waiting",
				nextAt: now + minute,
			});
		}
		expect(send).toHaveBeenCalledTimes(10);
	});

	it("coalesces overlapping write and recovery attempts and rejects stale results", async () => {
		const { env, account } = relayFixture();
		let finish!: (response: Response) => void;
		const held = new Promise<Response>((resolve) => {
			finish = resolve;
		});
		const send = vi.fn(() => held);
		vi.stubGlobal("fetch", send);
		const first = retryRelay(env, relay);
		await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
		try {
			await pokeRelaysIfUnheard(env, account());
			expect(await retryRelay(env, relay)).toEqual({ state: "pending" });
			await expect(
				account().completeRelayCrawl(relay, "unrelated", 0),
			).resolves.toBeNull();
			expect(send).toHaveBeenCalledTimes(1);
		} finally {
			finish(new Response(null, { status: 200 }));
		}
		expect(await first).toMatchObject({ state: "requested", status: 200 });
		expect(await retryRelay(env, relay)).toMatchObject({ state: "waiting" });
	});

	it("does not silently repeat an interrupted request after an object restart", async () => {
		const { env, account } = relayFixture();
		const send = vi.fn();
		vi.stubGlobal("fetch", send);
		const [request] = await account().claimRelayCrawls(
			env.DID,
			env.PDS_HOSTNAME,
			[relay],
			true,
		);
		const claim = request!.claim;
		if (claim.state !== "claimed") throw Error("missing test claim");
		await evictDurableObject(account());
		expect(await retryRelay(env, relay)).toEqual({ state: "pending" });
		expect(send).not.toHaveBeenCalled();
		await account().completeRelayCrawl(relay, claim.id, 0);
		await expect(
			account().completeRelayCrawl(relay, claim.id, 0),
		).resolves.toBeNull();
	});

	it("bounds explicit retries without interpreting an HTTP success as a receipt", async () => {
		const { env } = relayFixture();
		let now = Date.now();
		const time = vi.spyOn(Date, "now").mockReturnValue(now);
		const send = vi
			.fn(async () => new Response(null, { status: 202 }))
			.mockRejectedValueOnce(new Error("offline"));
		vi.stubGlobal("fetch", send);
		for (const delay of [1, 1, 2, 4, 8, 16, 32, 60, 60]) {
			const nextAt = now + delay * minute;
			expect(await retryRelay(env, relay)).toEqual({
				state: "requested",
				status: send.mock.calls.length === 1 ? null : 202,
				nextAt,
			});
			time.mockReturnValue(nextAt - 1);
			expect(await retryRelay(env, relay)).toEqual({
				state: "waiting",
				nextAt,
			});
			now = nextAt;
			time.mockReturnValue(now);
		}
		expect(send).toHaveBeenCalledTimes(9);
	});

	it("rejects a mismatched member, host, unconfigured destination or disabled account", async () => {
		const { env, account } = relayFixture();
		const send = vi.fn();
		vi.stubGlobal("fetch", send);
		await expect(
			retryRelay({ ...env, DID: "did:web:other.invalid" }, relay),
		).rejects.toThrow("Relay account unavailable");
		await expect(
			retryRelay({ ...env, PDS_HOSTNAME: "other.invalid" }, relay),
		).rejects.toThrow("Relay account unavailable");
		await expect(retryRelay(env, other)).rejects.toThrow("Unconfigured relay");
		await runInDurableObject(account(), async (instance) => {
			const storage = await instance.getStorage();
			await storage.setActive(false);
		});
		await expect(retryRelay(env, relay)).rejects.toThrow(
			"Relay account unavailable",
		);
		expect(send).not.toHaveBeenCalled();
	});
});
