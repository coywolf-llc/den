import { waitUntil } from "cloudflare:workers";
import type { PDSEnv } from "./types";
import type { AccountDurableObject } from "./account-do";
import type { RelayClaim } from "./relay-schedule";

type Account = DurableObjectStub<AccountDurableObject>;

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
) {
	if (claim.state !== "claimed") return claim;
	let status: number | null = null;
	let retryAfter = 0;
	try {
		const response = await fetch(
			origin + "/xrpc/com.atproto.sync.requestCrawl",
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ hostname }),
				redirect: "manual",
				signal: AbortSignal.timeout(10_000),
			},
		);
		status = response.status;
		retryAfter = retryDeadline(response.headers.get("Retry-After"), Date.now());
		void response.body?.cancel().catch(() => {});
	} catch {
		// A transport failure has no status or provider deadline.
	}
	const nextAt = await account.completeRelayCrawl(origin, claim.id, retryAfter);
	if (nextAt === null) throw new Error("Stale relay response");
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
	const [ticket] = await account.claimRelayCrawls(
		env.DID,
		env.PDS_HOSTNAME,
		[origin],
		true,
	);
	if (!ticket || ticket.origin !== origin)
		throw new Error("Relay account unavailable");
	return dispatch(account, env.PDS_HOSTNAME, origin, ticket.claim);
}

/** Passive checks run after writes. Network calls stay outside the account object. */
export function pokeRelaysIfUnheard(
	env: PDSEnv,
	account: Account,
): Promise<void> {
	const work = (async () => {
		const origins = configured(env);
		if (origins.length === 0) return;
		const tickets = await account.claimRelayCrawls(
			env.DID,
			env.PDS_HOSTNAME,
			origins,
			false,
		);
		await Promise.all(
			tickets.map(({ origin, claim }) =>
				dispatch(account, env.PDS_HOSTNAME, origin, claim),
			),
		);
	})().catch(() => {
		console.warn("Relay status unavailable");
	});
	try {
		waitUntil(work);
	} catch {
		// Direct calls in tests await the returned promise.
	}
	return work;
}
