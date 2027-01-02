import type { Context } from "hono";
import type { AuthedAppEnv } from "./types";
import type { Publication } from "./repo/member-write";
import { pokeRelaysIfUnheard } from "./relay";
import {
	bindMember,
	mediaStore,
	memberProof,
	getAccountDO,
	type MemberEnv,
} from "./account-routing";
import { pictureCid, type MemberMedia } from "./member-media-storage";
import {
	mediaDeadlineMs,
	isPictureCid,
	type MemberMediaStore,
} from "./member-media-store";
import { pictureType } from "./member-picture";

const uploadStatus = {
	InvalidGrant: 401,
	InsufficientScope: 403,
	UnapprovedPicture: 403,
	InvalidPicture: 400,
	BlobTooLarge: 400,
	MediaConflict: 409,
	MediaBusy: 409,
	MediaClosed: 409,
	MediaQuota: 429,
	MediaUnavailable: 503,
} as const;
type UploadFailure = keyof typeof uploadStatus;
class UploadError extends Error {
	constructor(readonly code: UploadFailure) {
		super(code);
	}
}

function requireCurrent(error: UploadFailure | null) {
	if (error) throw new UploadError(error);
}

// The deadline covers the entire operation. A timed-out PUT can still arrive.
// Keep the charge until a verified retry or confirmed collection.
export async function bounded<T>(work: (signal: AbortSignal) => Promise<T>) {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout>;
	const end = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(new Error("Media deadline exceeded"));
		}, mediaDeadlineMs);
	});
	try {
		return await Promise.race([work(controller.signal), end]);
	} finally {
		clearTimeout(timer!);
	}
}

async function readPicture(
	request: Request,
	limit: number,
	signal: AbortSignal,
) {
	const length = request.headers.get("Content-Length");
	if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit))
		throw new UploadError("BlobTooLarge");
	if (!request.body) throw new UploadError("InvalidPicture");
	const reader = request.body.getReader();
	const cancel = () => {
		void reader.cancel().catch(() => {}); // Preserve the original read failure.
	};
	signal.addEventListener("abort", cancel);
	try {
		const bytes = new Uint8Array(limit);
		let offset = 0;
		for (;;) {
			const chunk = await reader.read();
			signal.throwIfAborted();
			if (chunk.done) break;
			if (chunk.value.length > limit - offset)
				throw new UploadError("BlobTooLarge");
			if (!chunk.value.length) throw new UploadError("InvalidPicture");
			bytes.set(chunk.value, offset);
			offset += chunk.value.length;
		}
		if (length !== null && Number(length) !== offset)
			throw new UploadError("InvalidPicture");
		return bytes.subarray(0, offset);
	} finally {
		signal.removeEventListener("abort", cancel);
		cancel();
		reader.releaseLock();
	}
}

export async function uploadMemberPicture(
	c: Context<AuthedAppEnv>,
	env: MemberEnv & { MEDIA: MemberMedia },
) {
	c.header("Cache-Control", "no-store");
	const request = c.req.raw;
	const grant = c.get("auth").mediaGrant;
	const approval = env.MEDIA_APPROVAL;
	const { storage, limits } = env.MEDIA;
	try {
		const blob = await bounded(async (signal) => {
			if (!grant) throw new UploadError("InvalidGrant");
			using store = await mediaStore(env);
			const checkDeadline = () => {
				signal.throwIfAborted();
				if (Date.now() >= grant.end) throw new UploadError("InvalidGrant");
			};
			checkDeadline();
			requireCurrent(await store.check(grant));
			checkDeadline();
			if (
				!approval ||
				typeof approval.intent !== "string" ||
				!/^[a-zA-Z0-9_-]{1,128}$/.test(approval.intent)
			)
				throw new UploadError("UnapprovedPicture");
			const { intent } = approval;
			const bytes = await readPicture(request, limits.maxFileBytes, signal);
			const mime = pictureType(bytes, limits.maxPixels);
			if (!mime) throw new UploadError("InvalidPicture");
			const cid = await pictureCid(bytes);
			checkDeadline();
			if (cid !== approval.cid) throw new UploadError("UnapprovedPicture");
			// Only the confirmed Worker's snapshot sets this request's allowance.
			// Settlement and retries of a charged CID never reapply it.
			const reservation = await store.reserve(
				grant,
				{ cid, mime, size: bytes.length, intent },
				{ maxBytes: limits.maxBytes, maxObjects: limits.maxObjects },
			);
			if ("error" in reservation) throw new UploadError(reservation.error);
			checkDeadline();
			const { file, write } = reservation;
			if (write || (await storage.read(file, signal)) === null) {
				if (!write) {
					checkDeadline();
					requireCurrent(await store.retryWrite(grant, file, intent));
					checkDeadline();
				}
				const result = await storage.putStaged(file, bytes);
				// The original PUT may have arrived between GET and PUT.
				if (result === "exists" && (await storage.read(file, signal)) === null)
					throw new UploadError("MediaUnavailable");
			}
			signal.throwIfAborted();
			requireCurrent(await store.settle(grant, file, intent));
			checkDeadline();
			return {
				$type: "blob",
				ref: { $link: cid },
				mimeType: mime,
				size: bytes.length,
			};
		});
		return c.json({ blob });
	} catch (err) {
		if (!request.bodyUsed && !request.body?.locked)
			void request.body?.cancel().catch(() => {}); // Preserve the original upload failure.
		const error = err instanceof UploadError ? err.code : "MediaUnavailable";
		return c.json(
			{ error, message: "Managed picture upload refused" },
			uploadStatus[error],
		);
	}
}

/** Trusted host only. A failed ledger read rejects the whole snapshot. */
export function readMemberMediaUsage(member: MemberEnv) {
	return bounded(async (signal) => {
		const env = await bindMember(member);
		if (!env.MEDIA) throw new Error("Member media unavailable");
		using store = await mediaStore(env);
		signal.throwIfAborted();
		using usage = await store.usage();
		const { usedBytes, usedObjects, activeStages, pendingDeletes } = usage;
		return { usedBytes, usedObjects, activeStages, pendingDeletes };
	});
}

/** Trusted scheduler only. One member per call, never a bucket scan. */
export function collectMemberMedia(member: MemberEnv) {
	return bounded(async (signal) => {
		const env = await bindMember(member);
		if (!env.MEDIA) throw new Error("Member media unavailable");
		using store = await mediaStore(env);
		return await collectMediaBatch(store, env.MEDIA.storage, signal);
	});
}

// The account alarm uses its local ledger. A host turn uses the confirmed
// RPC facet. Both must claim and confirm the same exact incarnation.
export async function collectMediaBatch(
	store: MemberMediaStore | Awaited<ReturnType<typeof mediaStore>>,
	storage: MemberMedia["storage"],
	signal: AbortSignal,
) {
	signal.throwIfAborted();
	const inventory = await store.inventory();
	let deleted = 0,
		failed = 0;
	for (const file of inventory) {
		signal.throwIfAborted();
		try {
			if (!(await store.claim(file))) continue;
			signal.throwIfAborted();
			await storage.delete(file);
			signal.throwIfAborted();
			if (await store.deleted(file)) deleted++;
		} catch {
			signal.throwIfAborted();
			failed++;
		}
	}
	return { deleted, failed };
}

const writeStatus = {
	...uploadStatus,
	InvalidRecord: 400,
	InvalidRequest: 400,
	InvalidSwap: 400,
	RecordAlreadyExists: 409,
	MediaStageExpired: 400,
	MediaNotFound: 400,
} as const;

export async function publishMemberRecords(
	c: Context<AuthedAppEnv>,
	env: MemberEnv & { MEDIA: MemberMedia },
	request: Publication,
	batch = false,
) {
	const grant = c.get("auth").mediaGrant;
	if (!grant)
		return c.json(
			{ error: "InvalidGrant", message: "A member grant is required" },
			401,
		);
	const account = getAccountDO(env);
	try {
		const result = await bounded(async (signal) => {
			const end = Math.min(grant.end, Date.now() + mediaDeadlineMs);
			using repo = await account.repo();
			signal.throwIfAborted();
			return await repo.publish(
				memberProof(env),
				{ ...grant, end },
				{ ...request, intents: env.MEDIA_INTENTS },
				async (files) => {
					for (const file of files) {
						signal.throwIfAborted();
						if (!(await env.MEDIA.storage.read(file, signal)))
							throw new Error("MediaUnavailable");
					}
					signal.throwIfAborted();
				},
			);
		});
		if (!result) return c.json({});
		pokeRelaysIfUnheard(env, account);
		if (batch) return c.json(result);
		const { uri, cid, validationStatus } = result.results[0]!;
		return c.json({ commit: result.commit, uri, cid, validationStatus });
	} catch (err) {
		const error =
			err instanceof Error && Object.hasOwn(writeStatus, err.message)
				? (err.message as keyof typeof writeStatus)
				: "MediaUnavailable";
		return c.json(
			{ error, message: "Managed record write refused" },
			writeStatus[error],
		);
	}
}

/** For the host's isolated file origin. Recheck the current directory row
 * independently of the repository, including after a slow object read.
 * Null is a denial. Rejection means unavailable, never a missing picture. */
export function readMemberPicture(
	member: MemberEnv,
	cid: string,
	authorize: (signal: AbortSignal) => Promise<boolean>,
) {
	return bounded(async (signal) => {
		async function allowed() {
			signal.throwIfAborted();
			const decision = await authorize(signal);
			if (typeof decision !== "boolean") throw new Error("MediaUnavailable");
			return decision;
		}
		if (!isPictureCid(cid) || member.MEMBER.active !== true) return null;
		const env = await bindMember(member);
		if (!env.MEDIA) throw new Error("MediaUnavailable");
		using store = await mediaStore(env);
		if (!(await allowed())) return null;
		const file = await store.publicFile(cid);
		if (!file) return null;
		const bytes = await env.MEDIA.storage.read(file, signal);
		if (!bytes) throw new Error("MediaUnavailable");
		if (!(await allowed())) return null;
		const current = await store.publicFile(cid);
		signal.throwIfAborted();
		if (
			!current ||
			current.incarnation !== file.incarnation ||
			current.generation !== file.generation ||
			current.size !== file.size ||
			current.mime !== file.mime
		)
			return null;
		return { bytes, mimeType: file.mime, size: file.size };
	});
}

export function publicPicture(env: MemberEnv, cid: string) {
	return bounded(async () => {
		using store = await mediaStore(env);
		return store.publicFile(cid);
	});
}

export function publicPictures(env: MemberEnv, limit: number, cursor?: string) {
	return bounded(async () => {
		using store = await mediaStore(env);
		return store.listPublic(limit, cursor);
	});
}
