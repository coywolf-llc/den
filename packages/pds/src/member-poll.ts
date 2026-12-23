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
	authorize: (scope: MemberPollScope) => Promise<boolean>,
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
	if ((await authorize(scope)) !== true) throw new Error("Poll refused");

	const keypair = await getSigningKeypair({ SIGNING_KEY, SIGNING_KEY_PUBLIC });
	const token = await createServiceJwt(
		{ iss: owner.did, aud: audience, lxm: method, keypair },
		"poll",
	);
	const init: RequestInit & { cache: "no-store" } = {
		method: "GET",
		headers: { Authorization: `Bearer ${token}` },
		redirect: "manual",
		cache: "no-store",
		signal: AbortSignal.timeout(12_000),
	};
	const response = await fetch(
		`https://api.bsky.app/xrpc/${method}?${query}`,
		init,
	);
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel();
		throw new Error("Unexpected AppView redirect");
	}
	return response;
}
