import { BytesWrapper, CidLinkWrapper, decode } from "@atcute/cbor";
import { isNsid, isRecordKey, isTid } from "@atcute/lexicons/syntax";
import { readCarWithRoot, verifyRepo } from "@atproto/repo";
import type { MemberEnv } from "../account-routing";
import type { MemberMedia } from "../member-media-storage";
import { isPictureCid } from "../member-media-store";
import { recordPictures } from "../member-references";
import type { SqliteRepoStorage } from "./storage";

export type MemberSnapshot = {
	id: string;
	did: string;
	publicKey: string;
	keyGeneration: number;
	head: string;
	rev: string;
};

export type MemberRecovery = MemberSnapshot & {
	generation: number;
	importId: string;
};

export type ImportedReference = {
	recordUri: string;
	recordCid: string;
	cid: string;
	mimeType: string | null;
	size: number | null;
	issue: string | null;
};

export function checkOwner(env: MemberEnv, expected: MemberSnapshot) {
	if (
		env.MEMBER.id !== expected.id ||
		env.DID !== expected.did ||
		env.MEMBER.keyGeneration !== expected.keyGeneration ||
		env.SIGNING_KEY_PUBLIC !== expected.publicKey
	)
		throw new Error("RecoveryOwnerMismatch");
}

function inactiveGeneration(sql: SqlStorage) {
	const row = sql
		.exec<{
			active: number;
			generation: number;
			retired: number;
		}>(
			"SELECT active,generation,retired FROM repo_state JOIN member_media USING(id) WHERE id=1",
		)
		.one();
	if (row.retired) throw new Error("WriterRetired");
	if (row.active !== 0) throw new Error("AccountActive");
	return row.generation;
}

// Inspect the actual leaf, before a lexicon decoder can normalize a malformed
// envelope. Keep one diagnostic per record and CID, including legacy strings.
function references(
	collection: string,
	value: unknown,
	recordUri: string,
	recordCid: string,
	maxFileBytes: number,
) {
	const found = new Map<string, ImportedReference>();
	function report(
		cid: unknown,
		mime: unknown,
		size: unknown,
		issue: string | null,
	) {
		const name = typeof cid === "string" && cid.length <= 256 ? cid : "";
		const mimeType =
			typeof mime === "string" && mime.length <= 256 ? mime : null;
		const bytes =
			typeof size === "number" && Number.isSafeInteger(size) ? size : null;
		const prior = found.get(name);
		found.set(name, {
			recordUri,
			recordCid,
			cid: name,
			mimeType,
			size: bytes,
			issue: prior?.issue ?? issue,
		});
	}
	try {
		for (const { cid, mime, size } of recordPictures(
			collection,
			value,
			true,
		).values())
			report(cid, mime, size, size > maxFileBytes ? "PictureTooLarge" : null);
	} catch (error) {
		if (!(error instanceof Error) || error.message !== "InvalidRecord")
			throw error;
		// A rejected record cannot authorize even a well-formed sibling.
		// Still enumerate every candidate so an operator can reconcile it.
		const stack = [value];
		while (stack.length) {
			const item = stack.pop();
			if (isPictureCid(item)) {
				if (!found.has(item)) report(item, null, null, "UnsupportedField");
				continue;
			}
			if (!item || typeof item !== "object" || item instanceof BytesWrapper)
				continue;
			const blob = item as Record<string, unknown>;
			if ("$link" in blob) {
				if (!found.has(String(blob.$link)))
					report(blob.$link, null, null, "UnsupportedField");
				if (item instanceof CidLinkWrapper) continue;
			}
			if (
				blob.$type === "blob" ||
				"mimeType" in blob ||
				("size" in blob && "ref" in blob)
			) {
				const cid =
					(blob.ref as { $link?: unknown } | undefined)?.$link ?? blob.cid;
				const issue =
					"cid" in blob
						? "LegacyBlob"
						: blob.mimeType === "video/mp4"
							? "UnsupportedVideo"
							: blob.mimeType !== "image/png" && blob.mimeType !== "image/jpeg"
								? "UnsupportedFormat"
								: typeof blob.size === "number" &&
									  blob.size > Math.min(1_000_000, maxFileBytes)
									? "PictureTooLarge"
									: "UnsupportedField";
				report(cid, blob.mimeType, blob.size, issue);
			}
			for (const child of Object.values(blob)) stack.push(child);
		}
		if (!found.size) report(null, null, null, "InvalidRecord");
	}
	return found.values();
}

export async function importSnapshot(
	storage: SqliteRepoStorage,
	expected: MemberSnapshot,
	car: Uint8Array,
	limits: MemberMedia["limits"],
): Promise<MemberRecovery> {
	const { sql } = storage.durable;
	const generation = inactiveGeneration(sql);
	if (
		!(car instanceof Uint8Array) ||
		!car.length ||
		car.length > 100 * 1024 * 1024
	)
		throw new Error("InvalidArchive");
	const { root, blocks } = await readCarWithRoot(car).catch(() => {
		throw new Error("InvalidArchive");
	});
	if (root.toString() !== expected.head)
		throw new Error("RecoveryHeadMismatch");
	// This verifies every incoming CID, then the DID, signature, MST and
	// leaves against the incoming map alone. Discard unreachable blocks.
	const { commit, creates } = await verifyRepo(
		blocks,
		root,
		expected.did,
		"did:key:" + expected.publicKey,
	).catch(() => {
		throw new Error("UnverifiedArchive");
	});
	if (
		!commit.newBlocks.has(root) ||
		!isTid(commit.rev) ||
		commit.rev !== expected.rev
	)
		throw new Error("RecoveryRevisionMismatch");
	const collections = new Set<string>();
	const refs: ImportedReference[] = [];
	const seen = new Set<string>();
	for (const { collection, rkey, cid } of creates) {
		const uri = `at://${expected.did}/${collection}/${rkey}`;
		const bytes = commit.newBlocks.get(cid);
		if (!bytes || !isNsid(collection) || !isRecordKey(rkey) || seen.has(uri))
			throw new Error("InvalidArchive");
		seen.add(uri);
		collections.add(collection);
		for (const row of references(
			collection,
			decode(bytes),
			uri,
			cid.toString(),
			limits.maxFileBytes,
		))
			refs.push(row);
	}
	const importId = crypto.randomUUID();
	return storage.durable.transactionSync(() => {
		if (inactiveGeneration(sql) !== generation)
			throw new Error("RecoveryChanged");
		if (
			sql
				.exec(
					"SELECT 1 FROM member_file WHERE state='deleting' OR writeUntil>? LIMIT 1",
					Date.now(),
				)
				.toArray().length
		)
			throw new Error("MediaBusy");
		storage.replaceRepository(
			commit.newBlocks,
			root,
			commit.rev,
			collections,
			new Map(),
		);
		sql.exec("DELETE FROM imported_blobs");
		for (const ref of refs) {
			sql.exec(
				`INSERT INTO record_blob(recordUri,recordCid,blobCid,declaredMime,declaredSize,issue,visible)
				VALUES (?,?,?,?,?,?,0)`,
				ref.recordUri,
				ref.recordCid,
				ref.cid,
				ref.mimeType,
				ref.size,
				ref.issue,
			);
		}
		sql.exec(`UPDATE record_blob SET issue='ConflictingDeclaration' WHERE issue IS NULL AND blobCid IN
			(SELECT blobCid FROM record_blob GROUP BY blobCid HAVING min(declaredSize)<>max(declaredSize) OR min(declaredMime)<>max(declaredMime))`);
		const current = inactiveGeneration(sql);
		sql.exec(
			"INSERT INTO member_recovery(id,importId,head,rev,generation,total) VALUES(1,?,?,?,?,?)",
			importId,
			expected.head,
			expected.rev,
			current,
			refs.length,
		);
		return { ...expected, generation: current, importId };
	});
}
