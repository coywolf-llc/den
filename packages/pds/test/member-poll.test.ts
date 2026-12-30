import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
		PDS_HOSTNAME: `${name}.invalid` as const,
		HANDLE: `${name}.invalid` as const,
		DID: `did:web:${name}.invalid` as const,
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
	const inspect = async (url: string, init: RequestInit) => {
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
	};
	vi.stubGlobal("fetch", inspect);
	return {
		ids,
		seen,
		transport: (request: Request) => inspect(request.url, request),
	};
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
			if (count === 1)
				return Response.redirect("https://elsewhere.invalid/", 307);
			if (count === 2) return new Response(null, { status: 403 });
			throw Error("lost");
		});
		await expect(pollMemberAppView(a, page, allow)).rejects.toThrow("redirect");
		expect((await pollMemberAppView(a, page, allow)).status).toBe(403);
		await expect(pollMemberAppView(a, page, allow)).rejects.toThrow();
		expect(count).toBe(3);
	});

	it("preserves the native fetch response without options", async () => {
		const original = Response.json({ feed: [] });
		vi.stubGlobal("fetch", async () => original);
		const response = await pollMemberAppView(
			await member("reader"),
			page,
			allow,
		);
		expect(response === original).toBe(true);
		expect(await response.json()).toEqual({ feed: [] });
	});
});

// Observe a stuck operation without making the test itself wait for a timeout.
function outcome(work: Promise<unknown>) {
	let result = "pending";
	void work.then(
		() => {
			result = "fulfilled";
		},
		(error) => {
			result = error.name;
		},
	);
	return () => result;
}

function stalledBody(status = 200) {
	const cancel = vi.fn();
	const response = new Response(
		new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1]));
			},
			cancel,
		}),
		{ status },
	);
	return { response, cancel };
}

describe("controlled scheduled member reads", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		vi.stubGlobal("fetch", async () => {
			throw new Error("Unexpected default transport");
		});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("passes only a finished request and signs every authorized page afresh", async () => {
		const row = await member("reader");
		const { transport, ids, seen } = observe([row]);
		const fallback = vi.fn();
		vi.stubGlobal("fetch", fallback);
		const send = vi.fn(transport);
		const authorize = vi.fn(allow);
		for (const cursor of [undefined, "second"]) {
			const response = await pollMemberAppView(
				row,
				{ ...page, cursor },
				authorize,
				{ transport: send },
			);
			expect(await response.json()).toEqual({ member: "reader" });
		}
		expect(ids.size).toBe(2);
		expect(seen[1]).toBe(
			"reader https://api.bsky.app/xrpc/" +
				timeline +
				"?limit=30&cursor=second",
		);
		for (const args of send.mock.calls) {
			expect(args.length).toBe(1);
			expect(args[0] instanceof Request).toBe(true);
			expect("SIGNING_KEY" in args[0]).toBe(false);
		}
		authorize.mockResolvedValueOnce(false);
		await expect(
			pollMemberAppView(row, page, authorize, { transport: send }),
		).rejects.toThrow("Poll refused");
		expect(authorize).toHaveBeenCalledTimes(3);
		expect(send.mock.calls.length).toBe(2);
		expect(fallback).not.toHaveBeenCalled();
	});

	it("refuses a pre-cancelled job and checks cancellation after authorization", async () => {
		const row = await member("reader");
		const key = vi.spyOn(Secp256k1Keypair, "import");
		const transport = vi.fn();
		for (const before of [true, false]) {
			const parent = new AbortController();
			if (before) parent.abort();
			const authorize = vi.fn(async () => {
				parent.abort();
				return true;
			});
			await expect(
				pollMemberAppView(row, page, authorize, {
					signal: parent.signal,
					transport,
				}),
			).rejects.toMatchObject({ name: "AbortError" });
			expect(authorize).toHaveBeenCalledTimes(before ? 0 : 1);
		}
		expect(key.mock.calls.length).toBe(0);
		expect(transport.mock.calls.length).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("leaves the host in control of a seventh simultaneous send", async () => {
		const row = await member("reader");
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let sends = 0;
		const transport = async () => {
			if (++sends > 6) throw new Error("No permit");
			await gate;
			return new Response(null, { status: 204 });
		};
		const jobs = Array.from({ length: 6 }, () =>
			pollMemberAppView(row, page, allow, { transport }),
		);
		try {
			await vi.advanceTimersByTimeAsync(0);
			expect(sends).toBe(6);
			await expect(
				pollMemberAppView(row, page, allow, { transport }),
			).rejects.toThrow("No permit");
			expect(sends).toBe(7);
		} finally {
			release();
			await Promise.all(jobs);
		}
		expect(vi.getTimerCount()).toBe(0);
	});

	it("checks cancellation between key import and signature", async () => {
		const row = await member("reader");
		const parent = new AbortController();
		const original = Secp256k1Keypair.import.bind(Secp256k1Keypair);
		const signed = vi.fn();
		vi.spyOn(Secp256k1Keypair, "import").mockImplementationOnce(
			async (...args) => {
				const pair = await original(...args);
				vi.spyOn(pair, "sign").mockImplementation(async () => {
					signed();
					throw new Error("Unexpected signature");
				});
				parent.abort();
				return pair;
			},
		);
		const transport = vi.fn();
		await expect(
			pollMemberAppView(row, page, allow, { signal: parent.signal, transport }),
		).rejects.toMatchObject({ name: "AbortError" });
		await vi.advanceTimersByTimeAsync(0);
		expect(signed).toHaveBeenCalledTimes(0);
		expect(transport.mock.calls.length).toBe(0);
	});

	it("checks cancellation after signing and before sending", async () => {
		const row = await member("reader");
		const parent = new AbortController();
		const sign = Secp256k1Keypair.prototype.sign;
		vi.spyOn(Secp256k1Keypair.prototype, "sign").mockImplementationOnce(
			async function (this: Secp256k1Keypair, bytes) {
				const signature = await sign.call(this, bytes);
				parent.abort();
				return signature;
			},
		);
		const transport = vi.fn();
		await expect(
			pollMemberAppView(row, page, allow, { signal: parent.signal, transport }),
		).rejects.toMatchObject({ name: "AbortError" });
		await vi.advanceTimersByTimeAsync(0);
		expect(transport.mock.calls.length).toBe(0);
	});

	it("ends authorization that never answers at twelve seconds", async () => {
		const row = await member("reader");
		const transport = vi.fn();
		const state = outcome(
			pollMemberAppView(row, page, () => new Promise<boolean>(() => {}), {
				transport,
			}),
		);
		await vi.advanceTimersByTimeAsync(11999);
		expect(state()).toBe("pending");
		await vi.advanceTimersByTimeAsync(1);
		expect(state()).toBe("TimeoutError");
		expect(transport.mock.calls.length).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("ends the wait for missing headers and cancels a late answer", async () => {
		const row = await member("reader");
		const parent = new AbortController();
		const late = stalledBody();
		let finish!: (response: Response) => void;
		let sent!: AbortSignal;
		const transport = (request: Request) => {
			sent = request.signal;
			return new Promise<Response>((resolve) => {
				finish = resolve;
			});
		};
		const state = outcome(
			pollMemberAppView(row, page, allow, { transport, signal: parent.signal }),
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(sent?.aborted).toBe(false);
		parent.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(state()).toBe("AbortError");
		expect(sent.aborted).toBe(true);
		finish(late.response);
		await vi.advanceTimersByTimeAsync(0);
		expect(late.cancel).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("uses one deadline across authorization and stalled headers", async () => {
		const row = await member("reader");
		const transport = vi.fn(() => new Promise<Response>(() => {}));
		const state = outcome(
			pollMemberAppView(
				row,
				page,
				async () => {
					vi.advanceTimersByTime(11000);
					return true;
				},
				{ transport },
			),
		);
		await vi.advanceTimersByTimeAsync(999);
		expect(transport.mock.calls.length).toBe(1);
		expect(state()).toBe("pending");
		await vi.advanceTimersByTimeAsync(1);
		expect(state()).toBe("TimeoutError");
	});

	it("interrupts a stalled body on parent cancellation and timeout", async () => {
		const row = await member("reader");
		for (const timeout of [false, true]) {
			const parent = new AbortController();
			const { response, cancel } = stalledBody();
			const answer = await pollMemberAppView(row, page, allow, {
				signal: parent.signal,
				transport: async () => response,
			});
			const reader = answer.body!.getReader();
			await reader.read();
			const state = outcome(reader.read());
			await vi.advanceTimersByTimeAsync(0);
			expect(state()).toBe("pending");
			if (!timeout) parent.abort();
			await vi.advanceTimersByTimeAsync(timeout ? 12000 : 0);
			expect(state()).toBe(timeout ? "TimeoutError" : "AbortError");
			expect(cancel).toHaveBeenCalledTimes(1);
			expect(vi.getTimerCount()).toBe(0);
		}
	});

	it("interrupts a whole-body read without a second rejection", async () => {
		const row = await member("reader");
		const parent = new AbortController();
		const { response, cancel } = stalledBody();
		const answer = await pollMemberAppView(row, page, allow, {
			signal: parent.signal,
			transport: async () => response,
		});
		const state = outcome(answer.arrayBuffer());
		await vi.advanceTimersByTimeAsync(0);
		expect(state()).toBe("pending");
		parent.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(state()).toBe("AbortError");
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("cancels a completely unread body without waiting for a stuck cancellation", async () => {
		const row = await member("reader");
		const parent = new AbortController();
		const cancel = vi.fn(() => new Promise<void>(() => {}));
		const transport = async () => new Response(new ReadableStream({ cancel }));
		const answer = await pollMemberAppView(row, page, allow, {
			signal: parent.signal,
			transport,
		});
		parent.abort();
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
		await expect(answer.body!.getReader().read()).rejects.toMatchObject({
			name: "AbortError",
		});
	});

	it("applies the parent signal to the default send and propagates upstream read failures", async () => {
		const row = await member("reader");
		const parent = new AbortController();
		let child: AbortSignal | undefined;
		vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
			child = init.signal ?? undefined;
			return new Response(
				new ReadableStream({
					pull(c) {
						c.error(new Error("stream interrupted"));
					},
				}),
			);
		});
		const response = await pollMemberAppView(row, page, allow, {
			signal: parent.signal,
		});
		await expect(response.text()).rejects.toThrow("stream interrupted");
		expect(vi.getTimerCount()).toBe(0);
		parent.abort();
		expect(child?.aborted).toBe(false);
	});

	it("rejects redirects and other response addresses and cancels their bodies", async () => {
		const row = await member("reader");
		for (const kind of ["status", "redirected", "url"]) {
			const { response, cancel } = stalledBody(kind === "status" ? 307 : 200);
			if (kind === "redirected")
				Object.defineProperty(response, "redirected", { value: true });
			if (kind === "url")
				Object.defineProperty(response, "url", {
					value: "https://other.invalid/",
				});
			await expect(
				pollMemberAppView(row, page, allow, {
					transport: async () => response,
				}),
			).rejects.toThrow(/redirect|address/);
			expect(cancel).toHaveBeenCalledTimes(1);
			expect(vi.getTimerCount()).toBe(0);
		}
	});

	it("clears the timer and parent listener on completion, refusal, error and early close", async () => {
		const row = await member("reader");
		const parent = new AbortController();
		const signal = parent.signal;
		const add = vi.spyOn(signal, "addEventListener");
		const remove = vi.spyOn(signal, "removeEventListener");
		const clean = () => {
			expect(vi.getTimerCount()).toBe(0);
			expect(remove.mock.calls.map((c) => c[1])).toEqual(
				add.mock.calls.map((c) => c[1]),
			);
		};
		const transport = async () =>
			new Response("finished", { status: 403, headers: { "x-test": "ok" } });
		const answer = await pollMemberAppView(row, page, allow, {
			signal,
			transport,
		});
		expect(answer.status).toBe(403);
		expect(answer.headers.get("x-test")).toBe("ok");
		expect(await answer.text()).toBe("finished");
		clean();
		await expect(
			pollMemberAppView(row, page, async () => false, { signal, transport }),
		).rejects.toThrow("Poll refused");
		clean();
		await expect(
			pollMemberAppView(row, page, allow, {
				signal,
				transport: async () => {
					throw new Error("lost");
				},
			}),
		).rejects.toThrow("lost");
		clean();
		const { response, cancel } = stalledBody();
		const early = await pollMemberAppView(row, page, allow, {
			signal,
			transport: async () => response,
		});
		await early.body!.cancel();
		expect(cancel).toHaveBeenCalledTimes(1);
		clean();
		const empty = await pollMemberAppView(row, page, allow, {
			signal,
			transport: async () => new Response(null, { status: 204 }),
		});
		expect(empty.body).toBeNull();
		clean();
	});
});
