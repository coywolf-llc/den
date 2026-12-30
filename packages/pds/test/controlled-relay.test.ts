import { createExecutionContext, evictDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	fetchMember,
	retryRelay,
	type MemberEnv,
	type PDSEnv,
} from "../src/index";
import { pokeRelaysIfUnheard, recoverRelay } from "../src/relay";
import { grantMember, slots } from "./fixtures/pds-worker/members";
import { env } from "./helpers";
import { relayFixture } from "./relay-fixture";

const relay = "https://controlled.invalid";
const second = "https://other.invalid";
const crawl = "/xrpc/com.atproto.sync.requestCrawl";
const minute = 60000;
const start = Date.now();
const native = vi.fn(async () => new Response(null, { status: 202 }));

describe("controlled relay traffic", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
		vi.setSystemTime(start);
		vi.stubGlobal("fetch", native.mockClear());
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("keeps the legacy null status, native POST and delay without controls", async () => {
		const { env } = relayFixture(relay);
		native.mockRejectedValueOnce(new Error("offline"));
		expect(await retryRelay(env, relay)).toEqual({
			state: "requested",
			status: null,
			nextAt: start + minute,
		});
		expect(native).toHaveBeenCalledExactlyOnceWith(
			relay + crawl,
			expect.objectContaining({
				method: "POST",
				redirect: "manual",
				body: JSON.stringify({ hostname: env.PDS_HOSTNAME }),
			}),
		);
	});

	it("defers a refused request without reporting a send or permitting an immediate retry", async () => {
		const fixture = relayFixture(relay);
		const transport = vi.fn(async () => {
			throw new Error("No permit");
		});
		const row = { ...fixture.env, RELAY: { transport } };
		let now = start;
		for (const delay of [1, 1, 2, 4]) {
			const nextAt = now + delay * minute;
			expect(await retryRelay(row, relay)).toEqual({
				state: "deferred",
				nextAt,
			});
			await evictDurableObject(fixture.account());
			expect(await retryRelay(row, relay)).toEqual({
				state: "waiting",
				nextAt,
			});
			vi.setSystemTime(nextAt - 1);
			expect(await retryRelay(row, relay)).toEqual({
				state: "waiting",
				nextAt,
			});
			vi.setSystemTime(nextAt);
			now = nextAt;
		}
		expect(transport).toHaveBeenCalledTimes(4);
		expect(native.mock.calls.length).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("honors cancellation before send and retains the passive delay", async () => {
		const { env, account } = relayFixture(relay);
		const controller = new AbortController();
		const transport = vi.fn(async () => new Response(null, { status: 202 }));
		const row = { ...env, RELAY: { signal: controller.signal, transport } };
		controller.abort();
		expect(await retryRelay(row, relay)).toEqual({
			state: "deferred",
			nextAt: start + minute,
		});
		vi.setSystemTime(start + 6 * minute);
		await pokeRelaysIfUnheard({ ...env, RELAY: { transport } }, account());
		expect(transport.mock.calls.length).toBe(0);
		expect(native.mock.calls.length).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("does not send a second crawl during a concurrent run", async () => {
		const { env, account } = relayFixture(relay);
		let ready!: () => void, release!: (answer: Response) => void;
		const started = new Promise<void>((r) => {
			ready = r;
		});
		const transport = vi
			.fn(async () => new Response(null, { status: 202 }))
			.mockImplementationOnce(
				() =>
					new Promise<Response>((r) => {
						release = r;
						ready();
					}),
			);
		const row = { ...env, RELAY: { transport } };
		const first = retryRelay(row, relay).catch(() => null);
		await started;
		try {
			expect(await retryRelay(row, relay)).toEqual({ state: "pending" });
			await pokeRelaysIfUnheard(row, account());
			expect(transport.mock.calls.length).toBe(1);
			expect(
				await account().completeRelayCrawl(relay, crypto.randomUUID(), 0),
			).toBeNull();
		} finally {
			release(
				new Response(null, { status: 429, headers: { "Retry-After": "5400" } }),
			);
		}
		expect(await first).toEqual({
			state: "requested",
			status: 429,
			nextAt: start + 90 * minute,
		});
		await evictDurableObject(account());
		vi.setSystemTime(start + 61 * minute);
		await pokeRelaysIfUnheard(row, account());
		expect(await retryRelay(row, relay)).toEqual({
			state: "waiting",
			nextAt: start + 90 * minute,
		});
		expect(transport.mock.calls.length).toBe(1);
	});

	it("keeps a lost completion pending after eviction", async () => {
		const { env, account } = relayFixture(relay);
		const transport = vi.fn(async () => new Response(null, { status: 202 }));
		const row = { ...env, RELAY: { transport } };
		const stub = account();
		const interrupted = {
			claimRelayCrawls: (...args: Parameters<typeof stub.claimRelayCrawls>) =>
				stub.claimRelayCrawls(...args),
			completeRelayCrawl: async () => {
				throw Error("lost completion");
			},
		} as unknown as typeof stub;
		await expect(recoverRelay(row, interrupted, relay)).rejects.toThrow(
			"lost completion",
		);
		await evictDurableObject(account());
		vi.setSystemTime(start + 120 * minute);
		expect(await retryRelay(row, relay)).toEqual({ state: "pending" });
		expect(transport.mock.calls.length).toBe(1);
	});

	it("uses only the selected member's budget even when another member refuses", async () => {
		const counts = [0, 0];
		const rows = [grantMember(slots(env)[1]!), grantMember(slots(env)[2]!)].map(
			(row, i) => {
				const transport = async (...args: [Request]) => {
					const [req] = args;
					if (
						args.length !== 1 ||
						!(req instanceof Request) ||
						"SIGNING_KEY" in req ||
						req.redirect !== "manual" ||
						req.url !== relay + crawl ||
						req.method !== "POST" ||
						[...req.headers.keys()].join() !== "content-type" ||
						(await req.text()) !==
							JSON.stringify({ hostname: row.PDS_HOSTNAME })
					)
						throw Error("Wrong request");
					counts[i] = counts[i]! + 1;
					if (!i) throw Error("No permit");
					return new Response(null, { status: 202 });
				};
				return { ...row, RELAYS: relay, RELAY: { transport } };
			},
		);
		const pending = rows.map((row) => retryRelay(row, relay));
		rows[0]!.RELAY.transport = rows[1]!.RELAY.transport;
		const results = await Promise.all(pending);
		expect(counts).toEqual([1, 1]);
		expect(results.map((r) => r.state)).toEqual(["deferred", "requested"]);
		expect(native.mock.calls.length).toBe(0);
	});

	it("accounts for each passive origin after a real write without accepting client controls", async () => {
		const member = grantMember(slots(env)[3]!);
		const jobs: Promise<unknown>[] = [];
		const client = vi.fn();
		const transport = vi.fn(async (request: Request) => {
			if (request.url === second + crawl) throw Error("No permit");
			return new Response(null, { status: 200 });
		});
		const row: MemberEnv = {
			...member,
			RELAYS: relay + "," + second,
			RELAY: { transport, track: (job) => jobs.push(job) },
		};
		const request = Object.assign(
			new Request(
				"https://" +
					row.PDS_HOSTNAME +
					"/xrpc/com.atproto.repo.createRecord?transport=client",
				{
					method: "POST",
					headers: {
						"content-type": "application/json",
						authorization: "Bearer " + row.AUTH_TOKEN,
						transport: "client",
					},
					body: JSON.stringify({
						repo: row.DID,
						collection: "app.bsky.feed.post",
						record: {
							$type: "app.bsky.feed.post",
							text: "local",
							createdAt: new Date().toISOString(),
						},
					}),
				},
			),
			{ transport: client },
		);
		expect(
			(await fetchMember(request, row, createExecutionContext())).status,
		).toBe(200);
		expect(jobs).toHaveLength(1);
		expect(await jobs[0]).toEqual([
			{
				origin: relay,
				state: "requested",
				status: 200,
				nextAt: start + minute,
			},
			{ origin: second, state: "deferred", nextAt: start + minute },
		]);
		expect(transport.mock.calls.length).toBe(2);
		expect(client.mock.calls.length).toBe(0);
		expect(native.mock.calls.length).toBe(0);
	});

	it("cancels unread bodies and refuses a changed address or a redirect", async () => {
		for (const mode of ["normal", "redirect", "changed", "followed"]) {
			const { env } = relayFixture(relay);
			const cancel = vi.fn(() => new Promise<void>(() => {}));
			const response = new Response(
				new ReadableStream<Uint8Array>({ cancel }),
				{ status: mode === "redirect" ? 307 : 200 },
			);
			if (mode === "changed")
				Object.defineProperty(response, "url", { value: second + crawl });
			if (mode === "followed")
				Object.defineProperty(response, "redirected", { value: true });
			const row = { ...env, RELAY: { transport: async () => response } };
			expect((await retryRelay(row, relay)).state).toBe(
				mode === "normal" ? "requested" : "deferred",
			);
			expect(cancel).toHaveBeenCalledTimes(1);
			expect(vi.getTimerCount()).toBe(0);
		}
	});

	it("ends stalled headers on cancellation or ten seconds and discards late replies", async () => {
		for (const timeout of [false, true]) {
			const { env } = relayFixture(relay);
			const parent = new AbortController();
			const remove = vi.spyOn(parent.signal, "removeEventListener");
			let ready!: (signal: AbortSignal) => void,
				release!: (response: Response) => void;
			const started = new Promise<AbortSignal>((r) => {
				ready = r;
			});
			const row: PDSEnv = {
				...env,
				RELAY: {
					signal: parent.signal,
					transport: (request) =>
						new Promise<Response>((r) => {
							release = r;
							ready(request.signal);
						}),
				},
			};
			const result = retryRelay(row, relay);
			const signal = await started;
			if (timeout) await vi.advanceTimersByTimeAsync(10000);
			else parent.abort();
			expect(signal.aborted).toBe(true);
			expect(await result).toEqual({
				state: "deferred",
				nextAt: Date.now() + minute,
			});
			const cancel = vi.fn();
			release(new Response(new ReadableStream<Uint8Array>({ cancel })));
			await vi.advanceTimersByTimeAsync(0);
			expect(cancel).toHaveBeenCalledTimes(1);
			expect(remove).toHaveBeenCalledTimes(1);
			expect(vi.getTimerCount()).toBe(0);
		}
	});
});
