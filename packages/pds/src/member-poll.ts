import { memberIdentity, type MemberIdentity } from "./account-routing";
import { createServiceJwt, getSigningKeypair } from "./service-auth";

export interface MemberPoll {
	method:
		| "app.bsky.feed.getTimeline"
		| "app.bsky.notification.listNotifications";
	epoch: string;
	limit: number;
	cursor?: string;
	repliesOnly?: boolean;
}

export interface MemberPollOptions {
	/** Trusted host code only. Send the supplied request unchanged, with no redirects or retries. */
	transport?: (request: Request) => Promise<Response>;
	signal?: AbortSignal;
}

export type MemberPollScope = Readonly<
	ReturnType<typeof memberIdentity> & {
		epoch: string;
		method: MemberPoll["method"];
		audience: "did:web:api.bsky.app";
		repliesOnly: boolean;
	}
>;

/**
 * One read by a trusted scheduler. The host must check the entire scope against
 * primary, current authority including the DID key and revocation epoch on every
 * invocation. Never bind this helper to an HTTP request or a delegated client.
 * There is no object lookup or fallback to a previously approved connection.
 */
export async function pollMemberAppView(
	input: MemberIdentity,
	page: MemberPoll,
	authorize: (scope: MemberPollScope, signal: AbortSignal) => Promise<boolean>,
	{ transport, signal: parent }: MemberPollOptions = {},
): Promise<Response> {
	const { method, epoch, limit, cursor, repliesOnly = false } = page;
	if (
		(method !== "app.bsky.feed.getTimeline" &&
			method !== "app.bsky.notification.listNotifications") ||
		!Number.isSafeInteger(limit) ||
		limit < 1 ||
		limit > 100 ||
		typeof epoch !== "string" ||
		!/^[A-Za-z0-9_-]{1,128}$/.test(epoch) ||
		typeof repliesOnly !== "boolean" ||
		(repliesOnly && method !== "app.bsky.notification.listNotifications") ||
		(cursor !== undefined &&
			(typeof cursor !== "string" || !cursor.length || cursor.length > 2048))
	)
		throw new Error("Invalid poll");
	const query = new URLSearchParams({ limit: String(limit) });
	if (cursor !== undefined) query.set("cursor", cursor);
	if (repliesOnly) query.set("reasons", "reply");

	// Snapshot only the fields needed for this operation before the first await.
	const { MEMBER, DID, HANDLE, PDS_HOSTNAME, SIGNING_KEY, SIGNING_KEY_PUBLIC } =
		input;
	const owner = memberIdentity({
		MEMBER: { ...MEMBER },
		DID,
		HANDLE,
		PDS_HOSTNAME,
		SIGNING_KEY,
		SIGNING_KEY_PUBLIC,
	});
	const audience = "did:web:api.bsky.app";
	const scope = Object.freeze({
		...owner,
		epoch,
		method,
		audience,
		repliesOnly,
	});
	const url = `https://api.bsky.app/xrpc/${method}?${query}`;
	parent?.throwIfAborted();
	const read = async (signal: AbortSignal) => {
		signal.throwIfAborted();
		const allowed = await authorize(scope, signal);
		signal.throwIfAborted();
		if (allowed !== true) throw new Error("Poll refused");

		const keypair = await getSigningKeypair({
			SIGNING_KEY,
			SIGNING_KEY_PUBLIC,
		});
		signal.throwIfAborted();
		const token = await createServiceJwt(
			{ iss: owner.did, aud: audience, lxm: method, keypair },
			"poll",
		);
		const init: RequestInit & { cache: "no-store" } = {
			method: "GET",
			headers: { Authorization: `Bearer ${token}` },
			redirect: "manual",
			cache: "no-store",
			signal,
		};
		signal.throwIfAborted();
		const response = transport
			? await transport(new Request(url, init))
			: await fetch(url, init);
		if (
			response.redirected ||
			(response.type as string) === "opaqueredirect" ||
			(response.status >= 300 && response.status < 400) ||
			(response.url && response.url !== url)
		) {
			void response.body?.cancel().catch(() => {}); // Preserve the redirect failure.
			throw new Error("Unexpected AppView redirect or address");
		}
		return response;
	};
	// Keep the native fetch response (including its URL and body) for existing
	// callers. Native fetch observes the signal throughout body consumption.
	if (!parent && !transport)
		return await waitForHeaders(AbortSignal.timeout(12_000), read);
	return await withDeadline(parent, read);
}

// Race the whole operation, including callbacks that ignore their signal.
// Once headers arrive the body owns the same deadline until it closes.
async function withDeadline(
	parent: AbortSignal | undefined,
	run: (signal: AbortSignal) => Promise<Response>,
) {
	const controller = new AbortController();
	const { signal } = controller;
	const abort = () => controller.abort(parent?.reason);
	parent?.addEventListener("abort", abort);
	const timer = setTimeout(() => {
		controller.abort(
			new DOMException("AppView poll timed out", "TimeoutError"),
		);
	}, 12_000);
	const finish = () => {
		clearTimeout(timer);
		parent?.removeEventListener("abort", abort);
	};
	return await waitForHeaders(signal, run, finish);
}

async function waitForHeaders(
	signal: AbortSignal,
	run: (signal: AbortSignal) => Promise<Response>,
	finish?: () => void,
) {
	let rejectWait!: () => void;
	const interrupted = new Promise<never>((_, reject) => {
		rejectWait = () => reject(signal.reason);
		signal.addEventListener("abort", rejectWait);
	});
	const pending = run(signal);
	let streaming = false;
	try {
		const response = await Promise.race([pending, interrupted]);
		signal.throwIfAborted();
		if (!finish || !response.body) return response;
		const result = streamPage(response, response.body, signal, finish);
		streaming = true;
		return result;
	} catch (error) {
		// A transport may ignore cancellation and deliver headers later.
		void pending.then((response) => response.body?.cancel()).catch(() => {}); // Preserve the original failure.
		throw error;
	} finally {
		signal.removeEventListener("abort", rejectWait);
		if (!streaming) finish?.();
	}
}

function streamPage(
	response: Response,
	body: ReadableStream<Uint8Array>,
	signal: AbortSignal,
	finish: () => void,
) {
	const reader = body.getReader();
	let closed = false;
	let abort: () => void;
	function close(cancel: boolean, reason?: unknown) {
		if (closed) return;
		closed = true;
		signal.removeEventListener("abort", abort);
		finish();
		// Do not let an unresponsive source hold the caller open during cleanup.
		if (cancel) void reader.cancel(reason).catch(() => {}); // Caller already cancelled or received the error.
		reader.releaseLock();
	}
	const stream = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				abort = () => {
					controller.error(signal.reason);
					close(true, signal.reason);
				};
				signal.addEventListener("abort", abort);
			},
			async pull(controller) {
				try {
					const chunk = await reader.read();
					if (closed) return;
					if (chunk.done) {
						controller.close();
						close(false);
					} else controller.enqueue(chunk.value);
				} catch (error) {
					if (!closed) controller.error(error);
					close(true, error);
				}
			},
			cancel(reason) {
				close(true, reason);
			},
		},
		{ highWaterMark: 0 },
	);
	try {
		return typeof IdentityTransformStream === "undefined"
			? new Response(stream, response)
			: new PageResponse(stream, response);
	} catch (error) {
		close(true, error);
		throw error;
	}
}

// workerd reports a second, unhandled rejection when a JS stream errors
// during a whole-body read. Adapt only those reads to a native stream.
// Streaming callers need direct cancellation even before the first byte.
class PageResponse extends Response {
	private consume() {
		if (this.bodyUsed) throw new TypeError("Response body already used");
		const reader = this.body!.getReader();
		const { readable, writable } = new IdentityTransformStream();
		const writer = writable.getWriter();
		void writer.closed.catch(() => {}); // The receiving side reports aborts.
		void (async () => {
			try {
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					await writer.write(value);
				}
				await writer.close();
			} catch (error) {
				void reader.cancel(error).catch(() => {}); // Preserve the original read failure.
				void writer.abort(error).catch(() => {}); // Receiver may already have closed.
			} finally {
				reader.releaseLock();
				writer.releaseLock();
			}
		})();
		return new Response(readable, this);
	}
	override async arrayBuffer() {
		return await this.consume().arrayBuffer();
	}
	override async bytes() {
		return await this.consume().bytes();
	}
	override async text() {
		return await this.consume().text();
	}
	override async json<T>() {
		return await this.consume().json<T>();
	}
	override async blob() {
		return await this.consume().blob();
	}
	override async formData() {
		return await this.consume().formData();
	}
}
