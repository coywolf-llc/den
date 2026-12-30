/**
 * XRPC service proxying with atproto-proxy header support
 * See: https://atproto.com/specs/xrpc#service-proxying
 */

import type { Context } from "hono";
import { DidResolver } from "./did-resolver";
import { getAtprotoServiceEndpoint } from "@atcute/identity";
import { isDid, parseResourceUri } from "@atcute/lexicons/syntax";
import { createServiceJwt, getSigningKeypair } from "./service-auth";
import { type TokenData, permissionsFor } from "@coywolf/den-oauth-provider";
import { verifyAccessToken, TokenExpiredError } from "./session";
import { getProvider } from "./oauth";
import { serviceGrantCurrent } from "./middleware/auth";
import { getAccountDO } from "./account-routing";
import {
	changedDestination,
	waitForHeaders,
	withDeadline,
	type TransportOptions,
} from "./outbound";
import type { PDSEnv } from "./types";

const BLUESKY_MOD_SERVICE_DID = "did:plc:ar7c4by46qjdydhdevvrndac";

/**
 * Parse atproto-proxy header value
 * Format: "did:web:example.com#service_id"
 * Returns: { did: "did:web:example.com", serviceId: "service_id" }
 */
export function parseProxyHeader(
	header: string,
): { did: string; serviceId: string } | null {
	const parts = header.split("#");
	if (parts.length !== 2) {
		return null;
	}

	const [did, serviceId] = parts;
	if (!did?.startsWith("did:") || !serviceId) {
		return null;
	}

	return { did, serviceId };
}

/**
 * Override the default fallback route when no atproto-proxy header is present.
 * Resolved via the DID document like a header-driven route. Used for
 * createReport, which targets a moderation labeler rather than the AppView.
 */
export interface DefaultRoute {
	proxyDid: string;
	serviceId: string;
}

type ProxyContext = Context<{
	Bindings: PDSEnv & { PROXY?: TransportOptions };
}>;
type Control = Pick<TransportOptions, "transport"> & { signal: AbortSignal };

class Refusal {
	constructor(readonly response: Response) {}
}

// All controlled routes, including the two special methods, share a single
// deadline. Only an upstream body takes ownership of the timer.
export async function handleXrpcProxy(
	c: ProxyContext,
	didResolver: DidResolver,
	getLocalRecord?: LocalFeedRepository["getRecord"],
	defaultRoute?: DefaultRoute,
): Promise<Response> {
	const { signal, transport } = c.env.PROXY ?? {};
	if (!signal && !transport) {
		const result = await proxy(c, didResolver, getLocalRecord, defaultRoute);
		return result instanceof Response ? result : result.upstream;
	}
	let checkBody: (() => Promise<void>) | undefined;
	try {
		return await withDeadline(
			signal,
			async (signal) => {
				const result = await proxy(
					c,
					didResolver,
					getLocalRecord,
					defaultRoute,
					{
						signal,
						transport,
					},
				);
				if (result instanceof Response) throw new Refusal(result);
				checkBody = result.checkBody;
				return result.upstream;
			},
			12_000,
			async () => {
				try {
					await checkBody?.();
				} catch {
					// Headers have been returned. Fail the stream without exposing
					// storage errors or a partially authorized response.
					throw new Error("Proxy authorization ended");
				}
			},
		);
	} catch (error) {
		if (error instanceof Refusal) return error.response;
		const stopped =
			signal?.aborted ||
			(error instanceof DOMException && error.name === "TimeoutError");
		return c.json(
			{ error: "ServiceUnavailable", message: "Proxy request interrupted" },
			stopped ? 504 : 502,
		);
	}
}

async function proxy(
	c: ProxyContext,
	didResolver: DidResolver,
	getLocalRecord?: LocalFeedRepository["getRecord"],
	defaultRoute?: DefaultRoute,
	control?: Control,
) {
	// Extract XRPC method name from path (e.g., "app.bsky.feed.getTimeline")
	const url = new URL(c.req.url);
	const lxm = url.pathname.replace("/xrpc/", "");

	// Validate XRPC path to prevent path traversal
	if (lxm.includes("..") || lxm.includes("//")) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Invalid XRPC method path",
			},
			400,
		);
	}

	// Check for atproto-proxy header for explicit service routing
	const proxyHeader = c.req.header("atproto-proxy");
	let targetUrl: URL;

	const resolvedRoute = proxyHeader
		? parseProxyHeader(proxyHeader)
		: defaultRoute
			? { did: defaultRoute.proxyDid, serviceId: defaultRoute.serviceId }
			: null;

	if (proxyHeader && !resolvedRoute) {
		return c.json(
			{
				error: "InvalidRequest",
				message: `Invalid atproto-proxy header format: ${proxyHeader}`,
			},
			400,
		);
	}

	const isChat = lxm.startsWith("chat.bsky.");
	const audienceDid =
		resolvedRoute?.did ??
		(isChat ? "did:web:api.bsky.chat" : "did:web:api.bsky.app");
	const scopeAud = resolvedRoute
		? `${resolvedRoute.did}#${resolvedRoute.serviceId}`
		: isChat
			? "did:web:api.bsky.chat#bsky_chat"
			: "did:web:api.bsky.app#bsky_appview";
	const headers = new Headers();
	// Freeze the small allowlist before resolution or signing can yield.
	for (const name of [
		"accept",
		"accept-language",
		"content-type",
		"atproto-accept-labelers",
	]) {
		const value = c.req.header(name);
		if (value !== undefined) headers.set(name, value);
	}
	const auth = c.req.header("Authorization");
	const hasProof = c.req.raw.headers.has("DPoP");
	let userDid: string | undefined;
	let grant: TokenData | null = null;
	let sessionEnd: number | undefined;
	const invalid = () =>
		c.json(
			{ error: "InvalidToken", message: "Invalid account authorization" },
			401,
		);
	const insufficient = (methods: string[]) =>
		c.json(
			{
				error: "InsufficientScope",
				message: `Token does not grant rpc for ${methods.join(", ")} at aud=${scopeAud}`,
			},
			403,
		);
	let serviceAud = audienceDid;
	let serviceLxm = lxm;
	const feed = getLocalRecord && c.req.query("feed");
	async function authorize() {
		if (auth?.startsWith("DPoP ")) {
			try {
				using store = await getAccountDO(c.env).authStore();
				control?.signal.throwIfAborted();
				grant = await getProvider(c.env, store).verifyAccessToken(c.req.raw);
				if (grant) {
					const signedMethod =
						control && feed ? "app.bsky.feed.getFeedSkeleton" : serviceLxm;
					const required = signedMethod === lxm ? [lxm] : [lxm, signedMethod];
					const perms = permissionsFor(grant.scope);
					if (
						required.some(
							(method) => !perms.allowsRpc({ lxm: method, aud: scopeAud }),
						)
					)
						return insufficient(required);
					userDid = grant.sub;
				}
			} catch {
				return invalid();
			}
		} else if (auth?.startsWith("Bearer ")) {
			const token = auth.slice(7);
			const serviceDid = `did:web:${c.env.PDS_HOSTNAME}`;

			try {
				// Check static token first
				if (token === c.env.AUTH_TOKEN) {
					userDid = c.env.DID;
				} else {
					// Verify JWT
					const payload = await verifyAccessToken(
						token,
						c.env.JWT_SECRET,
						serviceDid,
					);
					if (payload.sub) {
						userDid = payload.sub;
						sessionEnd = payload.exp;
					}
				}
			} catch (err) {
				// Match official PDS: expired tokens return 400 with 'ExpiredToken'
				// This is required for clients to trigger automatic token refresh
				if (err instanceof TokenExpiredError) {
					return c.json(
						{
							error: "ExpiredToken",
							message: err.message,
						},
						400,
					);
				}
				// Other token verification failures are refused below.
			}
		}

		if ((auth !== undefined || hasProof) && userDid !== c.env.DID)
			return invalid();
	}

	// Preserve resolution-first behavior for native callers. For controlled
	// traffic the host must not spend a lookup on a denied request.
	if (control) {
		const denied = await authorize();
		if (denied) return denied;
		control.signal.throwIfAborted();
	}

	// Revalidate the same proof-bound grant without replaying the proof.
	// A mutable client header cannot replace the verified scope or destination.
	async function check() {
		if (!control) return;
		control.signal.throwIfAborted();
		if (
			(grant && !(await serviceGrantCurrent(c.env, grant))) ||
			(sessionEnd !== undefined && Date.now() >= sessionEnd * 1000)
		)
			throw new Refusal(invalid());
		control.signal.throwIfAborted();
	}

	const lookup: typeof fetch = async (input, init) => {
		if (!control) return fetch(input, init);
		const signal = init?.signal
			? AbortSignal.any([control.signal, init.signal])
			: control.signal;
		const request = new Request(input, { ...init, signal, redirect: "manual" });
		await check();
		return waitForHeaders(
			signal,
			async () => {
				signal.throwIfAborted();
				const response = await send(request, control);
				if (!response.ok) {
					void response.body?.cancel().catch(() => {}); // Preserve the lookup failure.
					throw new Error("Lookup refused");
				}
				return response;
			},
			() => {},
		);
	};
	// No background cache refresh or origin fetch can escape the host budget.
	if (control)
		didResolver = new DidResolver({
			fetch: async (input, init) => bufferDid(await lookup(input, init)),
		});

	if (feed && getLocalRecord) {
		try {
			const did = await resolveFeedGenDid(
				feed,
				didResolver,
				{ did: c.env.DID, getRecord: getLocalRecord },
				lookup,
			);
			if (did) {
				serviceAud = did;
				serviceLxm = "app.bsky.feed.getFeedSkeleton";
			} else if (control)
				return c.json(
					{ error: "InvalidRequest", message: "Feed unavailable" },
					400,
				);
		} catch (err) {
			if (control) throw err;
			// Existing callers fall back to the AppView when resolution fails.
		}
	}
	if (resolvedRoute) {
		try {
			// Resolve DID document to get service endpoint (with caching)
			const didDoc = await didResolver.resolve(resolvedRoute.did);
			control?.signal.throwIfAborted();
			if (!didDoc) {
				return c.json(
					{
						error: "InvalidRequest",
						message: `DID not found: ${resolvedRoute.did}`,
					},
					400,
				);
			}

			// getServiceEndpoint expects the ID to start with #
			const serviceId = resolvedRoute.serviceId.startsWith("#")
				? resolvedRoute.serviceId
				: `#${resolvedRoute.serviceId}`;
			const endpoint = getAtprotoServiceEndpoint(didDoc, {
				id: serviceId as `#${string}`,
			});

			if (!endpoint) {
				return c.json(
					{
						error: "InvalidRequest",
						message: `Service not found in DID document: ${resolvedRoute.serviceId}`,
					},
					400,
				);
			}

			// Use the resolved service endpoint
			targetUrl = new URL(endpoint);
			if (targetUrl.protocol !== "https:") {
				return c.json(
					{
						error: "InvalidRequest",
						message: "Proxy target must use HTTPS",
					},
					400,
				);
			}
			targetUrl.pathname = url.pathname;
			targetUrl.search = url.search;
		} catch (err) {
			if (control) throw err;
			return c.json(
				{
					error: "InvalidRequest",
					message: `Failed to resolve service: ${err instanceof Error ? err.message : String(err)}`,
				},
				400,
			);
		}
	} else {
		// Fallback: Route to Bluesky services based on lexicon namespace
		// These are well-known endpoints that don't require DID resolution
		const endpoint = isChat ? "https://api.bsky.chat" : "https://api.bsky.app";

		// Construct URL safely using URL constructor
		targetUrl = new URL(`/xrpc/${lxm}${url.search}`, endpoint);
	}

	if (!control) {
		const denied = await authorize();
		if (denied) return denied;
	} else await check();
	// Create service JWT if user is authenticated
	if (userDid) {
		try {
			const keypair = await getSigningKeypair(c.env);
			if (control) {
				await check();
				control.signal.throwIfAborted();
			}
			const serviceJwt = await createServiceJwt({
				iss: userDid,
				aud: serviceAud,
				lxm: serviceLxm,
				keypair,
			});
			headers.set("Authorization", `Bearer ${serviceJwt}`);
		} catch (error) {
			if (control) throw error;
			return c.json(
				{
					error: "ServiceUnavailable",
					message: "Could not authorize service request",
				},
				502,
			);
		}
	}
	const reqInit: RequestInit = {
		method: c.req.method,
		headers,
		redirect: "manual",
	};

	// Include body for non-GET requests
	if (c.req.method !== "GET" && c.req.method !== "HEAD") {
		reqInit.body = c.req.raw.body;
	}

	if (control) {
		await check();
		const request = new Request(targetUrl.toString(), {
			...reqInit,
			signal: control.signal,
		});
		control.signal.throwIfAborted();
		const response = await send(request, control);
		// While the final storage check is pending the body has no reader
		// yet. Release it even if that check outlives the job.
		const discard = () => {
			void response.body?.cancel().catch(() => {}); // Preserve the authorization failure.
		};
		control.signal.addEventListener("abort", discard);
		try {
			await check();
			return {
				upstream: response,
				checkBody: grant || sessionEnd !== undefined ? check : undefined,
			};
		} catch (error) {
			discard();
			throw error;
		} finally {
			control.signal.removeEventListener("abort", discard);
		}
	}
	const response = await fetch(targetUrl.toString(), reqInit);
	if (
		response.status >= 300 &&
		response.status < 400 &&
		response.status !== 304
	) {
		await response.body?.cancel();
		return c.json(
			{ error: "InvalidResponse", message: "Unexpected service redirect" },
			502,
		);
	}
	return { upstream: response };
}

async function send(request: Request, { transport }: Control) {
	const url = request.url;
	const response = transport ? await transport(request) : await fetch(request);
	if (
		changedDestination(response, url) ||
		(response.status >= 300 && response.status < 400 && response.status !== 304)
	) {
		void response.body?.cancel().catch(() => {}); // Preserve the address failure.
		throw new Error("Unexpected service redirect or address");
	}
	return response;
}

// The resolver pipes through two transforms. In workerd a cancelled source
// in that pipeline also raises an unhandled rejection. Finish the bounded
// read first, retaining @atcute's 20 KiB limit and subsequent validation.
async function bufferDid(response: Response) {
	const limit = 20 * 1024;
	const length = response.headers.get("content-length");
	const reader = response.body?.getReader();
	if (!reader) throw new Error("Missing DID document");
	try {
		if (
			length !== null &&
			(!Number.isSafeInteger(Number(length)) ||
				Number(length) <= 0 ||
				Number(length) > limit)
		)
			throw new Error("Invalid DID document length");
		const bytes = new Uint8Array(limit);
		let offset = 0;
		for (;;) {
			const { value, done } = await reader.read();
			if (done) return new Response(bytes.subarray(0, offset), response);
			if (offset + value.byteLength > limit)
				throw new Error("DID document too large");
			bytes.set(value, offset);
			offset += value.byteLength;
		}
	} catch (error) {
		void reader.cancel(error).catch(() => {}); // Preserve the read error.
		throw error;
	} finally {
		reader.releaseLock();
	}
}

interface LocalFeedRepository {
	did: string;
	getRecord: (collection: string, rkey: string) => Promise<unknown>;
}

/**
 * Resolve the service DID a feed generator runs on, given a feed AT-URI.
 * The feed record lives in the creator's repo and carries a `did` field
 * pointing at the feedgen service (e.g. did:web:foryou.club). Returns null if
 * the feed cannot be resolved, so callers can fall back to default proxying.
 */

async function resolveFeedGenDid(
	feed: string,
	didResolver: DidResolver,
	localRepo: LocalFeedRepository,
	lookup: typeof fetch,
): Promise<string | null> {
	const parsed = parseResourceUri(feed);
	if (!parsed.ok) return null;

	const { repo, collection, rkey } = parsed.value;
	if (collection !== "app.bsky.feed.generator" || !rkey) return null;
	if (!isDid(repo)) return null;

	// The local repo is authoritative for its records. A same-zone Worker route
	// cannot be reached via fetch, even when its public DID endpoint works.
	if (repo === localRepo.did) {
		const record = await localRepo.getRecord(collection, rkey);
		const feedDid = (record as { did?: unknown } | null)?.did;
		return typeof feedDid === "string" && isDid(feedDid) ? feedDid : null;
	}

	const didDoc = await didResolver.resolve(repo);
	if (!didDoc) return null;

	const pds = getAtprotoServiceEndpoint(didDoc, {
		id: "#atproto_pds",
		type: "AtprotoPersonalDataServer",
	});
	if (!pds) return null;

	// The endpoint comes from a third-party DID document; only fetch over HTTPS,
	// matching the proxy-target restriction in handleXrpcProxy.
	let recordUrl: URL;
	try {
		recordUrl = new URL("/xrpc/com.atproto.repo.getRecord", pds);
	} catch {
		return null;
	}
	if (recordUrl.protocol !== "https:") return null;

	recordUrl.searchParams.set("repo", repo);
	recordUrl.searchParams.set("collection", collection);
	recordUrl.searchParams.set("rkey", rkey);

	const res = await lookup(recordUrl, { redirect: "manual" });
	if (res.status >= 300 && res.status < 400) return null;
	if (!res.ok) return null;

	const body = (await res.json()) as { value?: { did?: unknown } };
	const feedDid = body.value?.did;
	return typeof feedDid === "string" && isDid(feedDid) ? feedDid : null;
}

/**
 * Proxy app.bsky.feed.getFeed.
 *
 * getFeed is routed to the AppView like any other read, but the service-auth
 * JWT must be addressed to the feed generator (aud = feedgen DID, lxm =
 * getFeedSkeleton) so the generator can authorize the user and record
 * per-user state. Without this, generators that validate the audience reject
 * the token and operate in a degraded, stateless mode. If the feed can't be
 * resolved native callers fall back to default proxying. Controlled calls
 * stop so a refused lookup cannot trigger a second route.
 */
export async function handleGetFeedProxy(
	c: ProxyContext,
	didResolver: DidResolver,
	getLocalRecord: LocalFeedRepository["getRecord"],
): Promise<Response> {
	return handleXrpcProxy(c, didResolver, getLocalRecord);
}

/**
 * Proxy com.atproto.moderation.createReport.
 *
 * Reports are routed to a moderation labeler rather than the AppView. If the
 * client sets an atproto-proxy header (e.g. to pick a different labeler),
 * routing follows the header. Otherwise reports go to Bluesky's default
 * moderation service. The outbound service-auth JWT's aud matches the chosen
 * labeler so it can authorize the user.
 */
export async function handleCreateReportProxy(
	c: Context<{ Bindings: PDSEnv }>,
	didResolver: DidResolver,
): Promise<Response> {
	if (c.req.header("atproto-proxy")) {
		return handleXrpcProxy(c, didResolver);
	}

	return handleXrpcProxy(c, didResolver, undefined, {
		proxyDid: BLUESKY_MOD_SERVICE_DID,
		serviceId: "atproto_labeler",
	});
}
