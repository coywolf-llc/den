import {
	bindMember,
	getAccountDO,
	memberProof,
	type MemberEnv,
} from "./account-routing";
import { bounded } from "./member-media";
import {
	pictureCid,
	restoreBytes,
	type MediaFile,
	type MemberMediaStorage,
} from "./member-media-storage";
import { pictureType } from "./member-picture";
import type { MemberRecovery, MemberSnapshot } from "./repo/member-import";
import {
	recoveryPageSize,
	type ManifestPage,
	type RecoveryCursor,
} from "./member-recovery-store";

async function destination(member: MemberEnv) {
	const env = await bindMember(member);
	if (!env.MEDIA) throw new Error("MediaClosed");
	return {
		account: getAccountDO(env),
		proof: memberProof(env),
		media: env.MEDIA,
	};
}

/** Private host operations. No HTTP credential authorizes recovery. */
export function importMemberRepository(
	member: MemberEnv,
	snapshot: MemberSnapshot,
	archive: Uint8Array,
) {
	const expected = { ...snapshot };
	return bounded(async (signal) => {
		const { account, proof } = await destination(member);
		using repo = await account.repo();
		signal.throwIfAborted();
		using ticket = await repo.importMember(proof, expected, archive);
		const {
			id,
			did,
			publicKey,
			keyGeneration,
			head,
			rev,
			generation,
			importId,
		} = ticket;
		return {
			id,
			did,
			publicKey,
			keyGeneration,
			head,
			rev,
			generation,
			importId,
		};
	});
}

export function retireMemberWriter(
	member: MemberEnv,
	snapshot: MemberSnapshot,
) {
	const expected = { ...snapshot };
	return bounded(async (signal) => {
		const { account, proof } = await destination(member);
		using repo = await account.repo();
		signal.throwIfAborted();
		await repo.retireWriter(proof, expected);
	});
}

export function readMemberRecovery(
	member: MemberEnv,
	recovery: MemberRecovery,
	after: RecoveryCursor = null,
) {
	const ticket = { ...recovery };
	return bounded(async (signal) => {
		const { account, proof } = await destination(member);
		using repo = await account.repo();
		using store = await repo.recovery(proof, ticket);
		signal.throwIfAborted();
		using page = await store.page(after);
		const { next, end, verifiedThrough, matched, sealed } = page;
		const entries = page.entries.map(
			({ cid, recordUri, recordCid, size, mimeType, issue, checked }) => ({
				cid,
				recordUri,
				recordCid,
				size,
				mimeType,
				issue,
				present: checked === 1,
			}),
		);
		return { entries, next, end, verifiedThrough, matched, sealed };
	});
}

async function readBack(
	storage: MemberMediaStorage,
	file: MediaFile,
	signal: AbortSignal,
) {
	signal.throwIfAborted();
	const bytes = await storage.read(file, signal).catch(() => {
		throw new Error("RecoveryReadFailed");
	});
	if (!bytes) throw new Error("MissingPicture");
	signal.throwIfAborted();
}

export function restoreMemberPicture(
	member: MemberEnv,
	recovery: MemberRecovery,
	cid: string,
	source: Uint8Array,
) {
	const ticket = { ...recovery };
	return bounded(async (signal) => {
		const { account, proof, media } = await destination(member);
		using repo = await account.repo();
		using store = await repo.recovery(proof, ticket);
		using expected = await store.expected(cid);
		if (
			!(source instanceof Uint8Array) ||
			source.length > media.limits.maxFileBytes
		)
			throw new Error("PictureTooLarge");
		const bytes = new Uint8Array(source);
		if ((await pictureCid(bytes)) !== cid)
			throw new Error("PictureCidMismatch");
		const mime = pictureType(bytes, media.limits.maxPixels);
		const issue =
			bytes.length !== expected.size
				? "PictureSizeMismatch"
				: !mime
					? "UnsupportedPicture"
					: mime !== expected.mime
						? "PictureTypeMismatch"
						: null;
		signal.throwIfAborted();
		if (issue) {
			await store.reject(cid, issue);
			throw new Error(issue);
		}
		using file = await store.reserve(cid);
		signal.throwIfAborted();
		if (file.write) await restoreBytes(media.storage, file, bytes);
		try {
			await readBack(media.storage, file, signal);
		} catch (error) {
			if (!file.write) await store.unverify(file);
			throw error;
		}
		await store.confirm(file);
		return { cid, size: bytes.length, mimeType: expected.mime };
	});
}

/** Supply the independent manifest in binary (CID, URI) order. Each
 * successfully checked page advances a durable exclusive position. */
export function verifyMemberRecovery(
	member: MemberEnv,
	recovery: MemberRecovery,
	manifest: ManifestPage,
) {
	const ticket = { ...recovery };
	return bounded(async (signal) => {
		if (
			!Array.isArray(manifest.entries) ||
			manifest.entries.length > recoveryPageSize
		)
			throw new Error("ManifestMismatch");
		const input = structuredClone(manifest);
		const { account, proof, media } = await destination(member);
		using repo = await account.repo();
		using store = await repo.recovery(proof, ticket);
		using page = await store.page(input.after);
		const files: MediaFile[] = [];
		for (const {
			cid,
			incarnation,
			size,
			mimeType,
			issue,
			checked,
		} of page.entries) {
			if (issue) throw new Error("UnsupportedPicture");
			if (!checked || !incarnation || !size || !mimeType)
				throw new Error("MissingPicture");
			const file = { cid, incarnation, size, mime: mimeType };
			try {
				await readBack(media.storage, file, signal);
			} catch (error) {
				await store.unverify(file);
				throw error;
			}
			files.push(file);
		}
		signal.throwIfAborted();
		using receipt = await store.advance(input, files);
		return { sealed: receipt.sealed, next: receipt.next };
	});
}
