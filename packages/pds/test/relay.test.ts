import { afterEach, describe, expect, it, vi } from "vitest";
import { env, worker } from "./helpers";
import { relayFixture } from "./relay-fixture";
import { RelaySchedule } from "../src/relay-schedule";
import type { AccountDurableObject } from "../src/account-do";
import { pokeRelaysIfUnheard } from "../src/relay";

type Stub = DurableObjectStub<AccountDurableObject>;

function fakeAccountDO(subscriberCount: number) {
	const data = new Map<string, unknown>();
	const schedule = new RelaySchedule({
		get: <T>(key: string) => data.get(key) as T | undefined,
		put: (key: string, value: unknown) => {
			data.set(key, value);
		},
	});
	return {
		claimRelayCrawls: async (
			_did: string,
			_host: string,
			origins: string[],
			retry: boolean,
		) => {
			const now = Date.now();
			if (!retry && (!schedule.check(now) || subscriberCount > 0)) return [];
			return origins.map((origin) => ({
				origin,
				claim: schedule.claim(origin, retry, now),
			}));
		},
		completeRelayCrawl: async (origin: string, id: string, after: number) =>
			schedule.complete(origin, id, after, Date.now()),
	} as unknown as Stub;
}

describe("pokeRelaysIfUnheard", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("sends requestCrawl to the default relay when nothing is subscribed", async () => {
		const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		await pokeRelaysIfUnheard({ ...env, RELAYS: undefined }, fakeAccountDO(0));

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0]! as unknown as [
			string,
			RequestInit,
		];
		expect(url).toBe("https://bsky.network/xrpc/com.atproto.sync.requestCrawl");
		expect(init.method).toBe("POST");
		expect(JSON.parse(init.body as string)).toEqual({
			hostname: env.PDS_HOSTNAME,
		});
	});

	it("does not poke while a subscriber is connected", async () => {
		const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		await pokeRelaysIfUnheard(env, fakeAccountDO(1));

		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("gives each PDS hostname an independent check and crawl interval", async () => {
		const requests: string[] = [];
		vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
			requests.push(JSON.parse(init.body as string).hostname);
			return new Response(null, { status: 200 });
		});
		const a = { ...env, PDS_HOSTNAME: "a.example" };
		const b = { ...env, PDS_HOSTNAME: "b.example" };
		const now = Date.now();
		const first = fakeAccountDO(0),
			second = fakeAccountDO(0);
		const time = vi.spyOn(Date, "now").mockReturnValue(now);
		try {
			await Promise.all([
				pokeRelaysIfUnheard(a, first),
				pokeRelaysIfUnheard(b, second),
			]);
			expect(requests.sort()).toEqual(["a.example", "b.example"]);
			await pokeRelaysIfUnheard({ ...a }, first);
			expect(requests).toHaveLength(2);

			// Subscriber checks can resume after five minutes, but a second
			// crawl request for either host still has to wait a full hour.
			time.mockReturnValue(now + 5 * 60_000);
			await pokeRelaysIfUnheard(a, first);
			await pokeRelaysIfUnheard(b, second);
			expect(requests).toHaveLength(2);
			time.mockReturnValue(now + 60 * 60_000);
			await pokeRelaysIfUnheard(b, second);
			await pokeRelaysIfUnheard(a, first);
			expect(requests.slice(2)).toEqual(["b.example", "a.example"]);
		} finally {
			time.mockRestore();
		}
	});

	it("checks an idle host even if a neighbor has a subscriber", async () => {
		const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		await pokeRelaysIfUnheard(
			{ ...env, PDS_HOSTNAME: "busy.example" },
			fakeAccountDO(1),
		);
		await pokeRelaysIfUnheard(
			{ ...env, PDS_HOSTNAME: "idle.example" },
			fakeAccountDO(0),
		);
		expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
			expect.any(String),
			expect.objectContaining({
				body: JSON.stringify({ hostname: "idle.example" }),
			}),
		);
	});

	it("rate-limits the subscriber check", async () => {
		const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const stub = fakeAccountDO(0);
		await pokeRelaysIfUnheard(env, stub);
		await pokeRelaysIfUnheard(env, stub);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("pokes every relay in a comma-separated RELAYS override", async () => {
		const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		await pokeRelaysIfUnheard(
			{
				...env,
				RELAYS: "https://relay-a.example, https://relay-b.example",
			},
			fakeAccountDO(0),
		);

		const urls = fetchMock.mock.calls
			.map((call) => (call as unknown as [string])[0])
			.sort();
		expect(urls).toEqual([
			"https://relay-a.example/xrpc/com.atproto.sync.requestCrawl",
			"https://relay-b.example/xrpc/com.atproto.sync.requestCrawl",
		]);
	});

	it("swallows relay fetch failures", async () => {
		const fetchMock = vi.fn(async () => {
			throw new Error("relay unreachable");
		});
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			pokeRelaysIfUnheard(env, fakeAccountDO(0)),
		).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("pokes the relay after a record write commits with no subscribers", async () => {
		const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const { env } = relayFixture();
		const response = await worker.fetch(
			new Request("http://pds.test/xrpc/com.atproto.repo.createRecord", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${env.AUTH_TOKEN}`,
				},
				body: JSON.stringify({
					repo: env.DID,
					collection: "app.bsky.feed.post",
					record: {
						$type: "app.bsky.feed.post",
						text: "relay poke test",
						createdAt: new Date().toISOString(),
					},
				}),
			}),
			env,
		);
		expect(response.status).toBe(200);

		await vi.waitFor(() => {
			expect(fetchMock).toHaveBeenCalledWith(
				"https://relay.invalid/xrpc/com.atproto.sync.requestCrawl",
				expect.objectContaining({ method: "POST" }),
			);
		});
	});
});
