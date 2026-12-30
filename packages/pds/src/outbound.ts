export interface TransportOptions {
	/** Trusted host code only. Send the supplied request unchanged, with no redirects or retries. */
	transport?: (request: Request) => Promise<Response>;
	signal?: AbortSignal;
}

/** An injected transport may have followed a redirect despite manual mode. */
export function changedDestination(response: Response, url: string) {
	return (
		response.redirected ||
		(response.type as string) === "opaqueredirect" ||
		Boolean(response.url && response.url !== url)
	);
}

// Race the whole operation, including callbacks that ignore their signal.
// Once headers arrive the body owns the same deadline until it closes.
export async function withDeadline(
	parent: AbortSignal | undefined,
	run: (signal: AbortSignal) => Promise<Response>,
	ms = 12_000,
	checkChunk?: () => Promise<void>,
) {
	parent?.throwIfAborted();
	const controller = new AbortController();
	const { signal } = controller;
	const abort = () => controller.abort(parent?.reason);
	parent?.addEventListener("abort", abort);
	const timer = setTimeout(() => {
		controller.abort(
			new DOMException("Outbound request timed out", "TimeoutError"),
		);
	}, ms);
	const finish = () => {
		clearTimeout(timer);
		parent?.removeEventListener("abort", abort);
	};
	return await waitForHeaders(signal, run, finish, checkChunk);
}

export async function waitForHeaders(
	signal: AbortSignal,
	run: (signal: AbortSignal) => Promise<Response>,
	finish?: () => void,
	checkChunk?: () => Promise<void>,
) {
	let rejectWait!: () => void;
	const interrupted = new Promise<never>((_, reject) => {
		rejectWait = () => reject(signal.reason);
		signal.addEventListener("abort", rejectWait);
	});
	const pending = (async () => {
		signal.throwIfAborted();
		return run(signal);
	})();
	let streaming = false;
	try {
		const response = await Promise.race([pending, interrupted]);
		signal.throwIfAborted();
		if (!finish || !response.body) return response;
		const result = streamResponse(
			response,
			response.body,
			signal,
			finish,
			checkChunk,
		);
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

function streamResponse(
	response: Response,
	body: ReadableStream<Uint8Array>,
	signal: AbortSignal,
	finish: () => void,
	checkChunk?: () => Promise<void>,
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
					} else {
						if (checkChunk) await checkChunk();
						if (!closed) controller.enqueue(chunk.value);
					}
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
		return streamResult(response, stream);
	} catch (error) {
		close(true, error);
		throw error;
	}
}

// Middleware can rebuild a Response to merge CORS headers. Reapply the
// workerd adapter at the Worker boundary without adding another reader.
export function streamResult(response: Response, body = response.body) {
	if (!body || (body === response.body && response instanceof StreamResponse))
		return response;
	return typeof IdentityTransformStream === "undefined"
		? new Response(body, response)
		: new StreamResponse(body, response);
}

// workerd reports a second, unhandled rejection when a JS stream errors
// during a whole-body read. Adapt only those reads to a native stream.
// Streaming callers need direct cancellation even before the first byte.
class StreamResponse extends Response {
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
