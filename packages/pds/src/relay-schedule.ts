// Owned by one account object. Claim and completion are synchronous storage
// turns. Never hold a transaction across a relay request.
const minute = 60_000;
const hour = 60 * minute;

type Deadline = {
	pending?: string;
	nextWrite: number;
	nextRetry: number;
	attempts: number;
};

export type RelayClaim =
	| { state: "waiting"; nextAt: number }
	| { state: "pending" }
	| { state: "claimed"; id: string };

export class RelaySchedule {
	constructor(private kv: Pick<SyncKvStorage, "get" | "put">) {}

	check(now: number) {
		const key = "relay:check";
		if ((this.kv.get<number>(key) ?? 0) > now) return false;
		this.kv.put(key, now + 5 * minute);
		return true;
	}

	claim(origin: string, retry: boolean, now: number): RelayClaim {
		const key = "relay:" + origin;
		const prior = this.kv.get<Deadline>(key);
		if (prior?.pending) return { state: "pending" };
		const nextAt = prior ? (retry ? prior.nextRetry : prior.nextWrite) : 0;
		if (now < nextAt) return { state: "waiting", nextAt };

		const id = crypto.randomUUID();
		const attempts =
			retry && prior && now < prior.nextRetry + hour ? prior.attempts + 1 : 1;
		this.kv.put<Deadline>(key, {
			pending: id,
			nextWrite: now + hour,
			nextRetry: now,
			attempts,
		});
		return { state: "claimed", id };
	}

	complete(origin: string, id: string, retryAfter: number, now: number) {
		const key = "relay:" + origin;
		const prior = this.kv.get<Deadline>(key);
		if (!prior?.pending || prior.pending !== id) return null;
		const attempts = prior.attempts;
		// 1, 1, 2, 4, ... minutes to a one-hour ceiling. A longer
		// provider deadline governs both the explicit and passive paths.
		const delay = Math.min(hour, minute * 2 ** Math.max(0, attempts - 2));
		const nextRetry = Math.max(now + delay, retryAfter);
		this.kv.put<Deadline>(key, {
			nextWrite: Math.max(now + hour, nextRetry),
			nextRetry,
			attempts,
		});
		return nextRetry;
	}
}
