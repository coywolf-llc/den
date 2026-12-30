import {
	changedDestination,
	waitForHeaders,
	withDeadline,
	type TransportOptions,
} from "./outbound";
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

export type MemberPollOptions = TransportOptions;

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
			changedDestination(response, url) ||
			(response.status >= 300 && response.status < 400)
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
