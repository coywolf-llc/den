import { waitUntil } from "cloudflare:workers";
import type { PDSEnv } from "./types";
import type { AccountDurableObject } from "./account-do";
import type { RelayClaim } from "./relay-schedule";
import {
	changedDestination,
	withDeadline,
	type TransportOptions,
} from "./outbound";

type Account = DurableObjectStub<AccountDurableObject>;

export interface RelayOptions extends TransportOptions {
	/** Register passive work with the host without blocking a successful write. */
	track?: (work: Promise<RelayCompletion[]>) => void;
}

type RelayCompletion = { origin: string } & (
	| Awaited<ReturnType<typeof dispatch>>
	| { state: "unresolved" }
);

function configured(env: PDSEnv): string[] {
	const origins = new Set<string>();
	for (const entry of (env.RELAYS ?? "https://bsky.network").split(",")) {
		let url: URL;
		try {
			url = new URL(entry.trim());
		} catch {
			continue;
		}
		if (url.username || url.password) continue;
		if (url.protocol === "https:" || url.protocol === "http:")
			origins.add(url.origin);
	}
	return [...origins];
}

function retryDeadline(value: string | null, now: number) {
	if (!value) return 0;
	if (/^\d+$/.test(value)) {
		return Math.min(Number.MAX_SAFE_INTEGER, now + Number(value) * 1000);
	}
	const date = Date.parse(value);
	return Number.isFinite(date) && date > now ? date : 0;
}

async function dispatch(
	account: Account,
	hostname: string,
	origin: string,
	claim: RelayClaim,
	{ transport, signal }: TransportOptions,
) {
	if (claim.state !== "claimed") return claim;
	const controlled = Boolean(transport || signal);
	const url = origin + "/xrpc/com.atproto.sync.requestCrawl";
	const init: RequestInit = {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ hostname }),
		redirect: "manual",
	};
	let status: number | null = null;
	let retryAfter = 0;
	try {
		const response = controlled
			? await withDeadline(
					signal,
					async (job) => {
						const request = new Request(url, { ...init, signal: job });
						job.throwIfAborted();
						const answer = transport
							? await transport(request)
							: await fetch(request);
						if (changedDestination(answer, url)) {
							void answer.body?.cancel().catch(() => {}); // Preserve the address failure.
							throw new Error("Unexpected relay address");
						}
						return answer;
					},
					10_000,
				)
			: await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
		retryAfter = retryDeadline(response.headers.get("Retry-After"), Date.now());
		void response.body?.cancel().catch(() => {}); // Only the response headers are used.
		if (
			!controlled ||
			(!signal?.aborted && !(response.status >= 300 && response.status < 400))
		)
			status = response.status;
	} catch {
		// A transport failure has no status or provider deadline.
	}
	// Even a refusal consumes a scheduling slot. Only this exact claim can
	// advance the durable deadlines. Never guess if completion itself fails.
	const nextAt = await account.completeRelayCrawl(origin, claim.id, retryAfter);
	if (nextAt === null) throw new Error("Stale relay response");
	if (controlled && status === null)
		return { state: "deferred" as const, nextAt };
	return { state: "requested" as const, status, nextAt };
}

/**
 * For a trusted recovery job with independent evidence of missed delivery.
 * A 2xx response acknowledges a request, never receipt of an event. Recheck
 * delivery before retrying. A pending attempt needs separate reconciliation.
 */
export async function recoverRelay(
	env: PDSEnv,
	account: Account,
	origin: string,
) {
	if (!configured(env).includes(origin)) throw new Error("Unconfigured relay");
	const { DID, PDS_HOSTNAME } = env;
	const options = { ...env.RELAY };
	const [ticket] = await account.claimRelayCrawls(
		DID,
		PDS_HOSTNAME,
		[origin],
		true,
	);
	if (!ticket || ticket.origin !== origin)
		throw new Error("Relay account unavailable");
	return dispatch(account, PDS_HOSTNAME, origin, ticket.claim, options);
}

/** Passive checks run after writes. Network calls stay outside the account object. */
export function pokeRelaysIfUnheard(
	env: PDSEnv,
	account: Account,
): Promise<void> {
	const { DID, PDS_HOSTNAME } = env;
	const { track, ...options } = { ...env.RELAY };
	const completion = (async (): Promise<RelayCompletion[]> => {
		const origins = configured(env);
		if (origins.length === 0) return [];
		const tickets = await account.claimRelayCrawls(
			DID,
			PDS_HOSTNAME,
			origins,
			false,
		);
		return Promise.all(
			tickets.map(async ({ origin, claim }): Promise<RelayCompletion> => {
				try {
					if (!origins.includes(origin)) throw new Error("Unconfigured relay");
					return {
						origin,
						...(await dispatch(account, PDS_HOSTNAME, origin, claim, options)),
					};
				} catch {
					console.warn("Relay completion unavailable");
					return { origin, state: "unresolved" };
				}
			}),
		);
	})();
	const work = completion.then(
		() => {},
		() => {
			console.warn("Relay status unavailable");
		},
	);
	try {
		track?.(completion);
	} catch {
		console.warn("Relay tracking unavailable");
	}
	try {
		waitUntil(work);
	} catch {
		// Direct calls in tests await the returned promise.
	}
	return work;
}
