import { pictureType } from "./member-picture";
import { CODEC_RAW, create, toString } from "@atcute/cid";

export type MediaFile = {
	cid: string;
	incarnation: string;
	size: number;
	mime: string;
};

type Bucket = Pick<R2Bucket, "put" | "get" | "delete">;
type Placement = { namespace: string; owner: string };
// Only recovery can repair a corrupt destination. The caller verifies the
// source against the expected CID before replacing bytes at that exact key.
const repairs = new WeakMap<
	MemberMediaStorage,
	(file: MediaFile, bytes: Uint8Array) => Promise<void>
>();
export function restoreBytes(
	storage: MemberMediaStorage,
	file: MediaFile,
	bytes: Uint8Array,
) {
	return repairs.get(storage)!(file, bytes);
}
const placements = new WeakMap<MemberMediaStorage, Placement>();

export interface MemberMediaStorage {
	putStaged(file: MediaFile, bytes: Uint8Array): Promise<"stored" | "exists">;
	/** Only an explicit absence returns null. Incomplete or corrupt reads throw. */
	read(file: MediaFile, signal: AbortSignal): Promise<Uint8Array | null>;
	delete(file: MediaFile): Promise<void>;
}

export async function pictureCid(bytes: Uint8Array) {
	return toString(await create(CODEC_RAW, bytes));
}

// Only Den constructs keys. Even a malformed persisted locator cannot escape
// its owner's prefix. Never return an R2 object (it exposes the key).
export function createMemberMediaStorage(
	bucket: Bucket,
	namespace: string,
	id: DurableObjectId,
): MemberMediaStorage {
	const owner = id.toString();
	if (
		typeof namespace !== "string" ||
		!/^[a-zA-Z0-9_-]{1,128}$/.test(namespace) ||
		!/^[a-f0-9]{64}$/.test(owner) ||
		typeof bucket?.put !== "function" ||
		typeof bucket.get !== "function" ||
		typeof bucket.delete !== "function"
	)
		throw new Error("Invalid media placement");
	function key({ cid, incarnation }: MediaFile) {
		if (
			!/^bafkrei[a-z2-7]{52}$/.test(cid) ||
			!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(incarnation)
		)
			throw new Error("Invalid media locator");
		return `den-at/v1/${owner}/${cid}/${incarnation}`;
	}
	const storage: MemberMediaStorage = {
		async putStaged(file, bytes) {
			const result = await bucket.put(key(file), bytes, {
				onlyIf: { etagDoesNotMatch: "*" },
				httpMetadata: { contentType: file.mime },
			});
			if (result === null) return "exists";
			if (result.size !== file.size) throw new Error("Unconfirmed media write");
			return "stored";
		},
		async read(file, signal) {
			signal.throwIfAborted();
			const result = await bucket.get(key(file));
			if (result === null) return null;
			const reader = result.body.getReader();
			const cancel = () => {
				void reader.cancel().catch(() => {}); // Preserve the original read failure.
			};
			signal.addEventListener("abort", cancel);
			try {
				signal.throwIfAborted();
				if (result.size !== file.size || file.size > ceilings.maxFileBytes)
					throw new Error("Unexpected media size");
				const bytes = new Uint8Array(file.size);
				let offset = 0;
				for (;;) {
					const chunk = await reader.read();
					signal.throwIfAborted();
					if (chunk.done) break;
					if (!chunk.value.length || chunk.value.length > file.size - offset)
						throw new Error("Invalid media stream");
					bytes.set(chunk.value, offset);
					offset += chunk.value.length;
				}
				if (offset !== file.size || (await pictureCid(bytes)) !== file.cid)
					throw new Error("Unexpected media digest");
				// A later upload limit must not hide an existing derivative.
				if (pictureType(bytes, ceilings.maxPixels) !== file.mime)
					throw new Error("Unexpected media type");
				signal.throwIfAborted();
				return bytes;
			} finally {
				signal.removeEventListener("abort", cancel);
				cancel();
				reader.releaseLock();
			}
		},
		delete(file) {
			return bucket.delete(key(file));
		},
	};
	repairs.set(storage, async (file, bytes) => {
		const result = await bucket.put(key(file), bytes, {
			httpMetadata: { contentType: file.mime },
		});
		if (result?.size !== file.size) throw new Error("UnconfirmedMediaWrite");
	});
	placements.set(storage, { namespace, owner });
	return Object.freeze(storage);
}

const ceilings = {
	maxFileBytes: 2_000_000,
	maxPixels: 32_000_000,
	maxStages: 16,
	collectionLimit: 20,
};

export const stageLifetime = 86_400_000;
export const grace = 2 * stageLifetime;

type Allowance = number | "unlimited";
export type MediaQuota = { maxBytes: Allowance; maxObjects: Allowance };

export interface MemberMedia {
	/** Canonical HTTPS origin dedicated to public files. */
	origin?: string;
	storage: MemberMediaStorage;
	clientId: string;
	policy: 1;
	limits: Record<keyof typeof ceilings, number> &
		MediaQuota & {
			/** Total lifetime from staging a never-referenced upload, in seconds. */
			maxDraftSeconds?: number;
		};
}

function checkedLimit(value: unknown, ceiling: number, minimum = 1) {
	if (
		typeof value !== "number" ||
		!Number.isSafeInteger(value) ||
		value < minimum ||
		value > ceiling
	)
		throw new Error("Invalid member media limit");
	return value;
}

// Validate both the directory snapshot and the private reservation RPC.
export function mediaQuota({ maxBytes, maxObjects }: MediaQuota): MediaQuota {
	return {
		maxBytes:
			maxBytes === "unlimited" ? maxBytes : checkedLimit(maxBytes, 2 ** 40),
		maxObjects:
			maxObjects === "unlimited"
				? maxObjects
				: checkedLimit(maxObjects, 1_000_000),
	};
}

// Canonicalize both independently resolved rows, including every limit.
// The opaque prefix is wholly determined by the selected account object.
export function resolveMedia(media: MemberMedia, id: DurableObjectId) {
	const placement = placements.get(media?.storage);
	if (
		!placement ||
		placement.owner !== id.toString() ||
		media.policy !== 1 ||
		typeof media.clientId !== "string" ||
		!media.clientId ||
		media.clientId.length > 2048
	)
		throw new Error("Invalid member media configuration");
	const limits: MemberMedia["limits"] = {
		...ceilings,
		...mediaQuota(media.limits),
	};
	for (const name of Object.keys(ceilings) as Array<keyof typeof ceilings>) {
		limits[name] = checkedLimit(media.limits[name], ceilings[name]);
	}
	if ("maxDraftSeconds" in media.limits)
		limits.maxDraftSeconds = checkedLimit(
			media.limits.maxDraftSeconds,
			(stageLifetime + grace) / 1000,
			3600,
		);
	const { origin } = media;
	if (
		origin !== undefined &&
		(typeof origin !== "string" ||
			!origin.startsWith("https://") ||
			new URL(origin).origin !== origin)
	)
		throw new Error("Invalid media origin");
	return {
		placement,
		policy: media.policy,
		clientId: media.clientId,
		limits,
		origin,
	};
}
