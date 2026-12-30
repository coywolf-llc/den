import { createExecutionContext } from "cloudflare:test";
import { Secp256k1Keypair } from "@atproto/crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	fetchMember,
	pollMemberAppView,
	type MemberEnv,
	type MemberPollOptions,
} from "../src/index";
import { verifyServiceJwt } from "../src/service-auth";
import { grantMember, slots } from "./fixtures/pds-worker/members";
import { env } from "./helpers";
import { approval, identity, retire } from "./member-approval";

const a = grantMember(slots(env)[1]!);
const b = grantMember(slots(env)[2]!);
const timeline = "app.bsky.feed.getTimeline";
const notices = "app.bsky.notification.listNotifications";
const audience = "did:web:api.bsky.app";
const explicit = "did:web:service.invalid#app";
const fallback = vi.fn(async () => new Response(null, { status: 503 }));

function input(row = a, method = timeline, proxy?: string) {
	return new Request("https://" + row.PDS_HOSTNAME + "/xrpc/" + method, {
		headers: {
			Authorization: "Bearer " + row.AUTH_TOKEN,
			...(proxy && { "atproto-proxy": proxy }),
			accept: "application/json",
			cookie: "private",
			transport: "client",
			"x-private": "local",
		},
	});
}
function call(options?: MemberPollOptions, request = input(), row = a) {
	return fetchMember(
		request,
		{ ...row, PROXY: options },
		createExecutionContext(),
	);
}
function stalled(status = 200) {
	const cancel = vi.fn(() => new Promise<void>(() => {}));
	const response = new Response(new ReadableStream<Uint8Array>({ cancel }), {
		status,
	});
	return { response, cancel };
}
function service(endpoint = "https://target.invalid") {
	return Response.json({
		id: "did:web:service.invalid",
		"@context": ["https://www.w3.org/ns/did/v1"],
		service: [
			{ id: "#app", type: "AtprotoAppView", serviceEndpoint: endpoint },
		],
	});
}

describe("controlled member proxy", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		vi.stubGlobal("fetch", fallback.mockClear());
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("ignores a client transport and binds each signed request to its host budget", async () => {
		const client = vi.fn(async () => new Response(null, { status: 418 }));
		const seen: string[] = [];
		function job(row: MemberEnv) {
			const original = Object.assign(
				input(row, timeline + "?transport=client"),
				{ transport: client },
			);
			const options = {
				transport: async (...args: [Request]) => {
					const [request] = args;
					expect(args.length).toBe(1);
					expect("SIGNING_KEY" in request).toBe(false);
					expect(request.method).toBe("GET");
					expect(request.redirect).toBe("manual");
					expect(request.url).toBe(
						"https://api.bsky.app/xrpc/" + timeline + "?transport=client",
					);
					expect([...request.headers.keys()].sort()).toEqual([
						"accept",
						"authorization",
					]);
					const claims = await verifyServiceJwt(
						request.headers.get("authorization")!.slice(7),
						row,
						audience,
						row.DID,
					);
					expect(claims.lxm).toBe(timeline);
					seen.push(row.DID);
					return new Response(null, { status: 204 });
				},
			};
			const result = call(options, original, row);
			options.transport = client;
			original.headers.set("atproto-proxy", explicit);
			return result;
		}
		const results = await Promise.all([job(a), job(b)]);
		expect(client.mock.calls.length).toBe(0);
		expect(results.map((r) => r.status)).toEqual([204, 204]);
		expect(seen.sort()).toEqual([a.DID, b.DID].sort());
		expect(fallback.mock.calls.length).toBe(0);
	});

	it("preserves native fetch, manual redirects and 304 without controls", async () => {
		fallback.mockResolvedValueOnce(new Response(null, { status: 304 }));
		const result = await call();
		expect(result.status).toBe(304);
		expect(fallback).toHaveBeenCalledTimes(1);
		expect(fallback).toHaveBeenCalledWith(
			"https://api.bsky.app/xrpc/" + timeline,
			expect.objectContaining({ method: "GET", redirect: "manual" }),
		);
		expect(vi.getTimerCount()).toBe(0);
	});

	for (const method of [timeline, notices] as const) {
		it(
			method +
				" matches a populated scheduled page and rechecks the DPoP grant",
			async () => {
				const flow = await approval(
					a,
					identity(),
					`atproto rpc:${method}?aud=${audience}%23bsky_appview`,
				);
				const receipt = await flow.register();
				const tokens = await flow.exchange();
				const page =
					method === timeline
						? { feed: [{ post: { text: "local" } }] }
						: { notifications: [{ reason: "reply" }] };
				const ids = new Set<string>();
				const transport = vi.fn(async (request: Request) => {
					expect(request.url).toBe(
						"https://api.bsky.app/xrpc/" + method + "?limit=5",
					);
					const claims = await verifyServiceJwt(
						request.headers.get("authorization")!.slice(7),
						a,
						audience,
						a.DID,
					);
					expect(claims.lxm).toBe(method);
					ids.add(claims.jti!);
					return Response.json(page);
				});
				const row = { ...a, PROXY: { transport } };
				const path = "/xrpc/" + method + "?limit=5";
				const direct = await pollMemberAppView(
					a,
					{ epoch: "one", method, limit: 5 },
					async () => true,
					{ transport },
				);
				const proxy = await flow.resource(tokens, path, row);
				expect(await proxy.json()).toEqual(await direct.json());
				expect(ids.size).toBe(2);
				expect(
					(await flow.resource(tokens, path, row, undefined, explicit)).status,
				).toBe(403);
				expect(
					(
						await flow.resource(
							tokens,
							"/xrpc/" + (method === timeline ? notices : timeline),
							row,
						)
					).status,
				).toBe(403);
				const sign = Secp256k1Keypair.prototype.sign;
				vi.spyOn(Secp256k1Keypair.prototype, "sign").mockImplementationOnce(
					async function (this: Secp256k1Keypair, bytes) {
						const signature = await sign.call(this, bytes);
						await retire(receipt, a);
						return signature;
					},
				);
				expect((await flow.resource(tokens, path, row)).status).toBe(401);
				expect(transport.mock.calls.length).toBe(2);
				expect(fallback.mock.calls.length).toBe(0);
			},
		);
	}

	it("puts DID resolution and the HTTPS service under one budget", async () => {
		const urls: string[] = [];
		const transport = async (request: Request) => {
			urls.push(request.url);
			if (urls.length === 1) {
				expect(request.headers.has("authorization")).toBe(false);
				return service();
			}
			const claims = await verifyServiceJwt(
				request.headers.get("authorization")!.slice(7),
				a,
				"did:web:service.invalid",
				a.DID,
			);
			expect(claims.lxm).toBe(timeline);
			return new Response(null, { status: 204 });
		};
		const result = await call({ transport }, input(a, timeline, explicit));
		expect(result.status).toBe(204);
		expect(urls).toEqual([
			"https://service.invalid/.well-known/did.json",
			"https://target.invalid/xrpc/" + timeline,
		]);
		for (const denied of [
			service("http://target.invalid"),
			new Response(null, { status: 302 }),
			new Response(null, { status: 403 }),
		]) {
			const refuse = vi.fn(async () => denied);
			expect(
				(await call({ transport: refuse }, input(a, timeline, explicit))).ok,
			).toBe(false);
			expect(refuse).toHaveBeenCalledTimes(1);
		}
		expect(fallback.mock.calls.length).toBe(0);
	});

	it("never falls back after a denied feed lookup or a refused send", async () => {
		for (const method of [
			"app.bsky.feed.getFeed?feed=at://did:web:service.invalid/app.bsky.feed.generator/one",
			timeline,
		]) {
			const transport = vi.fn(async () => {
				throw Error("No permit");
			});
			const res = await call({ transport }, input(a, method));
			expect(res.ok).toBe(false);
			expect(transport).toHaveBeenCalledTimes(1);
			expect(fallback.mock.calls.length).toBe(0);
		}
	});

	it("counts the feed document, record and signed AppView call separately", async () => {
		const urls: string[] = [];
		const transport = async (request: Request) => {
			urls.push(request.url);
			expect(request.redirect).toBe("manual");
			if (urls.length < 3)
				expect(request.headers.has("authorization")).toBe(false);
			if (urls.length === 1)
				return Response.json({
					id: "did:web:service.invalid",
					"@context": ["https://www.w3.org/ns/did/v1"],
					service: [
						{
							id: "#atproto_pds",
							type: "AtprotoPersonalDataServer",
							serviceEndpoint: "https://records.invalid",
						},
					],
				});
			if (urls.length === 2)
				return Response.json({ value: { did: "did:web:generator.invalid" } });
			const claims = await verifyServiceJwt(
				request.headers.get("authorization")!.slice(7),
				a,
				"did:web:generator.invalid",
				a.DID,
			);
			expect(claims.lxm).toBe("app.bsky.feed.getFeedSkeleton");
			return Response.json({ feed: [] });
		};
		const path =
			"app.bsky.feed.getFeed?feed=at://did:web:service.invalid/app.bsky.feed.generator/one";
		const result = await call({ transport }, input(a, path));
		expect(await result.json()).toEqual({ feed: [] });
		expect(urls.map((url) => new URL(url).hostname)).toEqual([
			"service.invalid",
			"records.invalid",
			"api.bsky.app",
		]);
		expect(fallback.mock.calls.length).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("preserves the POST body on the explicit reporting route", async () => {
		const request = new Request(
			"https://" + a.PDS_HOSTNAME + "/xrpc/com.atproto.moderation.createReport",
			{
				method: "POST",
				headers: {
					"atproto-proxy": explicit,
					authorization: "Bearer " + a.AUTH_TOKEN,
					"content-type": "application/json",
				},
				body: "{}",
			},
		);
		let count = 0;
		const transport = async (request: Request) => {
			if (++count === 1) return service();
			expect(request.url).toBe(
				"https://target.invalid/xrpc/com.atproto.moderation.createReport",
			);
			expect(request.method).toBe("POST");
			expect(await request.text()).toBe("{}");
			return new Response(null, { status: 204 });
		};
		expect((await call({ transport }, request)).status).toBe(204);
		expect(count).toBe(2);
		expect(fallback.mock.calls.length).toBe(0);
	});

	it("ends a whole-body read when the parent cancels", async () => {
		const parent = new AbortController();
		const { response, cancel } = stalled();
		const result = await call({
			transport: async () => response,
			signal: parent.signal,
		});
		const text = result.text().then(
			() => "done",
			(e) => e.name,
		);
		parent.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(await text).toBe("AbortError");
	});

	it("cancels a stalled DID body and never signs or sends to a second route", async () => {
		const parent = new AbortController();
		const { response, cancel } = stalled();
		response.headers.set("content-type", "application/json");
		const sign = vi.spyOn(Secp256k1Keypair.prototype, "sign");
		let ready!: () => void;
		const started = new Promise<void>((r) => {
			ready = r;
		});
		const transport = vi.fn(async () => {
			ready();
			return response;
		});
		const pending = call(
			{ transport, signal: parent.signal },
			input(a, timeline, explicit),
		);
		await started;
		await vi.advanceTimersByTimeAsync(0);
		parent.abort();
		expect((await pending).status).toBe(504);
		await vi.advanceTimersByTimeAsync(0);
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(sign.mock.calls.length).toBe(0);
		expect(transport.mock.calls.length).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("bounds streamed DID documents before accepting the service", async () => {
		const cancel = vi.fn();
		const valid = await service().text();
		const transport = vi.fn(
			async () =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(c) {
							c.enqueue(new TextEncoder().encode(valid.padEnd(20 * 1024)));
							c.enqueue(new Uint8Array([32]));
						},
						cancel,
					}),
					{ headers: { "content-type": "application/json" } },
				),
		);
		expect(
			(await call({ transport }, input(a, timeline, explicit))).status,
		).toBe(400);
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(transport.mock.calls.length).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("uses native fetch with only a parent signal and stops pre-cancelled work", async () => {
		const parent = new AbortController();
		const options = { signal: parent.signal };
		fallback.mockResolvedValueOnce(new Response(null, { status: 304 }));
		expect((await call(options)).status).toBe(304);
		parent.abort();
		expect((await call(options)).status).toBe(504);
		expect(fallback.mock.calls.length).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("discards a response when the member retires the grant before headers", async () => {
		const flow = await approval(
			a,
			identity(),
			`atproto rpc:${timeline}?aud=${audience}%23bsky_appview`,
		);
		const receipt = await flow.register();
		const tokens = await flow.exchange();
		const { response, cancel } = stalled();
		const transport = async () => {
			await retire(receipt, a);
			return response;
		};
		const result = await flow.resource(tokens, "/xrpc/" + timeline, {
			...a,
			PROXY: { transport },
		});
		expect(result.status).toBe(401);
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("withholds a delayed body chunk after grant retirement", async () => {
		const flow = await approval(
			a,
			identity(),
			`atproto rpc:${timeline}?aud=${audience}%23bsky_appview`,
		);
		const receipt = await flow.register();
		const tokens = await flow.exchange();
		const cancel = vi.fn();
		let deliver!: () => void;
		const transport = async () =>
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						deliver = () => controller.enqueue(new Uint8Array([1]));
					},
					cancel,
				}),
			);
		const result = await flow.resource(tokens, "/xrpc/" + timeline, {
			...a,
			PROXY: { transport },
		});
		const read = result.body!.getReader().read();
		expect(await retire(receipt, a)).toBe("tokens");
		deliver();
		await expect(read).rejects.toThrow("Proxy authorization ended");
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("refuses redirects and a changed response address and cancels the body", async () => {
		for (const fields of [
			{ url: "https://other.invalid/" },
			{ redirected: true },
			{ status: 307 },
		]) {
			const { response, cancel } = stalled(fields.status);
			Object.defineProperties(
				response,
				Object.getOwnPropertyDescriptors(fields),
			);
			const res = await call({ transport: async () => response });
			expect(res.status).toBe(502);
			expect(cancel).toHaveBeenCalledTimes(1);
		}
	});

	it("checks cancellation before signing", async () => {
		await call({ transport: async () => new Response(null, { status: 204 }) });
		const parent = new AbortController();
		const original = Secp256k1Keypair.import.bind(Secp256k1Keypair);
		const signed = vi.fn();
		vi.spyOn(Secp256k1Keypair, "import").mockImplementationOnce(
			async (...args) => {
				const pair = await original(...args);
				vi.spyOn(pair, "sign").mockImplementation(async () => {
					signed();
					throw Error("Unexpected signature");
				});
				parent.abort();
				return pair;
			},
		);
		const transport = vi.fn();
		const res = await call({ signal: parent.signal, transport });
		await vi.advanceTimersByTimeAsync(0);
		expect(res.status).toBe(504);
		expect(signed).toHaveBeenCalledTimes(0);
		expect(transport.mock.calls.length).toBe(0);
	});

	it("checks cancellation after signing before send", async () => {
		const parent = new AbortController();
		const sign = Secp256k1Keypair.prototype.sign;
		vi.spyOn(Secp256k1Keypair.prototype, "sign").mockImplementationOnce(
			async function (this: Secp256k1Keypair, bytes) {
				const result = await sign.call(this, bytes);
				parent.abort();
				return result;
			},
		);
		const transport = vi.fn();
		const res = await call({ signal: parent.signal, transport });
		await vi.advanceTimersByTimeAsync(0);
		expect(res.status).toBe(504);
		expect(transport.mock.calls.length).toBe(0);
	});

	it("ends stalled headers and cancels a late reply", async () => {
		const { response, cancel } = stalled();
		let ready!: () => void, release!: (response: Response) => void;
		const started = new Promise<void>((r) => {
			ready = r;
		});
		const pending = call({
			transport: () =>
				new Promise<Response>((resolve) => {
					release = resolve;
					ready();
				}),
		});
		await started;
		await vi.advanceTimersByTimeAsync(12000);
		expect((await pending).status).toBe(504);
		release(response);
		await vi.advanceTimersByTimeAsync(0);
		expect(cancel).toHaveBeenCalledTimes(1);
	});

	it("interrupts a stalled body and clears the deadline and listener", async () => {
		for (const timeout of [false, true]) {
			const parent = new AbortController();
			const remove = vi.spyOn(parent.signal, "removeEventListener");
			const { response, cancel } = stalled();
			const result = await call({
				transport: async () => response,
				signal: parent.signal,
			});
			const read = result
				.body!.getReader()
				.read()
				.then(
					() => "done",
					(e) => e.name,
				);
			if (timeout) await vi.advanceTimersByTimeAsync(12000);
			else parent.abort();
			await vi.advanceTimersByTimeAsync(0);
			expect(cancel).toHaveBeenCalledTimes(1);
			expect(await read).toBe(timeout ? "TimeoutError" : "AbortError");
			expect(remove).toHaveBeenCalledTimes(1);
			expect(vi.getTimerCount()).toBe(0);
		}
	});

	it("clears the timer after normal completion, early close and refusal", async () => {
		for (const status of [200, 204, 403, 302]) {
			const result = await call({
				transport: async () =>
					new Response(status === 204 ? null : "body", { status }),
			});
			if (status === 200) expect(await result.text()).toBe("body");
			else if (status === 403) await result.body?.cancel();
			expect(vi.getTimerCount()).toBe(0);
		}
	});
});
