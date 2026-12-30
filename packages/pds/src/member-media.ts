import type { Context } from "hono";
import type { AuthedAppEnv } from "./types";
import { bindMember, mediaStore, type MemberEnv } from "./account-routing";
import { pictureCid, type MemberMedia } from "./member-media-storage";
import { mediaDeadlineMs } from "./member-media-store";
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
async function bounded<T>(work: (signal: AbortSignal) => Promise<T>) {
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
			// The reservation and settlement transactions also check the grant.
			const reservation = await store.reserve(grant, {
				cid,
				mime,
				size: bytes.length,
				intent,
			});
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

/** Trusted scheduler only. One member per call, never a bucket scan. */
export function collectMemberMedia(member: MemberEnv) {
	return bounded(async (signal) => {
		const env = await bindMember(member);
		if (!env.MEDIA) throw new Error("Member media unavailable");
		const { storage } = env.MEDIA;
		using store = await mediaStore(env);
		signal.throwIfAborted();
		const inventory = await store.inventory();
		let deleted = 0,
			failed = 0;
		for (const file of inventory) {
			signal.throwIfAborted();
			try {
				// Only the account ledger authorizes an idempotent delete.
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
	});
}
