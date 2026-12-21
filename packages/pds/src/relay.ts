import { waitUntil } from "cloudflare:workers";
import type { PDSEnv } from "./types";
import type { AccountDurableObject } from "./account-do";

const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const POKE_INTERVAL_MS = 60 * 60 * 1000;

// A relay crawls a hostname. Use the configured PDS host, which may differ
// between write requests handled by the same Worker isolate.
type RelayGate = { nextCheckAt: number; nextPokeAt: number };
const gates = new Map<string, RelayGate>();

function claimCheck(hostname: string, now: number): RelayGate | undefined {
	const gate = gates.get(hostname);
	if (gate && now < gate.nextCheckAt) return;

	// Drop inactive hosts when another host first writes. An active host
	// keeps its own crawl deadline across repeated subscriber checks.
	if (!gate) {
		for (const [host, prior] of gates) {
			if (now >= prior.nextCheckAt && now >= prior.nextPokeAt)
				gates.delete(host);
		}
	}
	const current = gate ?? { nextCheckAt: 0, nextPokeAt: 0 };
	current.nextCheckAt = now + CHECK_INTERVAL_MS;
	gates.set(hostname, current);
	return current;
}

/** Reset the rate-limit gates (for tests). */
export function resetRelayPokeState(): void {
	gates.clear();
}

/**
 * After a successful write, check that someone is subscribed to the
 * firehose and send the relay a requestCrawl if not. A relay that has
 * marked this host offline never retries on its own — requestCrawl is
 * the only way back onto its crawl list.
 *
 * In each isolate, check each host at most every five minutes and request
 * a crawl at most hourly per host. Schedule via waitUntil so the write response
 * never waits on it; the outbound fetch happens in the Worker, never
 * inside the Durable Object (see repo/firehose.ts).
 *
 * Returns the scheduled work so tests can await it.
 */
export function pokeRelaysIfUnheard(
	env: PDSEnv,
	accountDO: DurableObjectStub<AccountDurableObject>,
): Promise<void> | undefined {
	const gate = claimCheck(env.PDS_HOSTNAME, Date.now());
	if (!gate) return;

	const work = (async () => {
		const status = await accountDO.getFirehoseStatus();
		if (status.subscribers.length > 0) return;

		if (Date.now() < gate.nextPokeAt) return;
		gate.nextPokeAt = Date.now() + POKE_INTERVAL_MS;

		const relays = (env.RELAYS ?? "https://bsky.network").split(",");
		await Promise.all(
			relays.map(async (relay) => {
				try {
					const url = new URL(
						"/xrpc/com.atproto.sync.requestCrawl",
						relay.trim(),
					);
					await fetch(url.toString(), {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ hostname: env.PDS_HOSTNAME }),
					});
				} catch (err) {
					// Invalid RELAYS entry or unreachable relay: the next write
					// retries after the poke interval.
					console.warn(`requestCrawl to ${relay.trim()} failed:`, err);
				}
			}),
		);
	})().catch((err) => {
		console.warn("Firehose subscriber check failed:", err);
	});
	try {
		waitUntil(work);
	} catch {
		// No execution context (direct calls in tests): the caller awaits
		// the returned promise instead.
	}
	return work;
}
