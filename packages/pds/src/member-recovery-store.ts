import { validPause, validSeal, incompletePicture } from "./member-activity";
import { RpcTarget } from "cloudflare:workers";
import { grace, isPictureCid } from "./member-media-store";
import type { MediaFile } from "./member-media-storage";
import type {
	ImportedReference,
	MemberRecovery,
	MemberSnapshot,
} from "./repo/member-import";

// The host drains the source before switching its directory. Retirement
// persists across eviction, even for a caller holding an old confirmed stub.
export function retireWriter(
	storage: DurableObjectStorage,
	expected: MemberSnapshot,
) {
	return storage.transactionSync(() => {
		const sql = storage.sql;
		const row = sql
			.exec(
				`SELECT root_cid,rev,active,retired FROM repo_state
			JOIN member_media USING(id) WHERE id=1`,
			)
			.one();
		if (row.active !== 0) throw new Error("AccountActive");
		if (row.root_cid !== expected.head || row.rev !== expected.rev)
			throw new Error("RecoveryChanged");
		if (!row.retired)
			sql.exec(
				"UPDATE member_media SET retired=1,phase='closed',generation=generation+1 WHERE id=1",
			);
	});
}

function complete(sql: SqlStorage) {
	const row = sql
		.exec(
			`SELECT total,matched,(SELECT count(*) FROM record_blob) AS actual
		FROM member_recovery WHERE id=1`,
		)
		.one();
	if (row.total !== row.actual || row.matched !== row.total)
		throw new Error("ManifestMismatch");
	if (sql.exec(incompletePicture).toArray().length)
		throw new Error("RecoveryIncomplete");
}

// The transition and the trigger that consumes the proof share the caller's
// synchronous transaction. A pause does not need file reads or reindexing.
export function activateMember(sql: SqlStorage) {
	const row = sql
		.exec(
			"SELECT active,phase,retired FROM repo_state JOIN member_media USING(id) WHERE id=1",
		)
		.one();
	if (row.retired) throw new Error("WriterRetired");
	if (row.active === 1 && row.phase === "ready") return;
	if (!sql.exec(validPause).toArray().length) {
		if (!sql.exec(validSeal).toArray().length)
			throw new Error("MediaSealRequired");
		complete(sql);
	}
	sql.exec("UPDATE repo_state SET active=1 WHERE id=1");
}

type Position = { cid: string; recordUri: string };
export type RecoveryCursor = Position | null;
export type ManifestEntry = Position & {
	recordCid: string;
	size: number;
	mimeType: string;
};
export type ManifestPage = {
	after: RecoveryCursor;
	entries: ManifestEntry[];
	end: boolean;
};
type Row = ImportedReference & { incarnation: string | null; checked: number };
type Progress = {
	phase: string;
	afterCid: string | null;
	afterUri: string | null;
	matched: number;
};
export const recoveryPageSize = 16;
function same(a: RecoveryCursor, b: RecoveryCursor) {
	return (
		a === b || (!!a && !!b && a.cid === b.cid && a.recordUri === b.recordUri)
	);
}

export class RecoveryStore extends RpcTarget {
	readonly #storage: DurableObjectStorage;
	readonly #sql: SqlStorage;
	readonly #ticket: MemberRecovery;
	constructor(storage: DurableObjectStorage, ticket: MemberRecovery) {
		super();
		this.#storage = storage;
		this.#sql = storage.sql;
		this.#ticket = ticket;
	}

	#progress(read = false) {
		const { head, rev, generation, importId } = this.#ticket;
		const [row] = this.#sql
			.exec<Progress>(
				`SELECT m.phase,c.afterCid,c.afterUri,c.matched
			FROM member_recovery c JOIN member_media m USING(id) JOIN repo_state r USING(id)
			WHERE c.importId=? AND c.head=? AND c.rev=? AND c.generation=?
			AND c.head=r.root_cid AND c.rev=r.rev AND c.generation=m.generation AND m.retired=0 AND r.active=0`,
				importId,
				head,
				rev,
				generation,
			)
			.toArray();
		if (!row || !(row.phase === "closed" || (read && row.phase === "sealed")))
			throw new Error("RecoveryChanged");
		return {
			sealed: row.phase === "sealed",
			matched: row.matched,
			verifiedThrough:
				row.afterCid === null
					? null
					: { cid: row.afterCid, recordUri: row.afterUri! },
		};
	}

	page(after: RecoveryCursor) {
		const progress = this.#progress(true);
		if (
			after !== null &&
			(!after ||
				typeof after.cid !== "string" ||
				!after.recordUri ||
				!this.#sql
					.exec(
						"SELECT 1 FROM record_blob WHERE blobCid=? AND recordUri=?",
						after.cid,
						after.recordUri,
					)
					.toArray().length)
		)
			throw new Error("InvalidCursor");
		const entries = this.#sql
			.exec<Row>(
				`SELECT b.blobCid AS cid,b.recordUri,b.recordCid,b.declaredSize AS size,
			b.declaredMime AS mimeType,b.issue,f.incarnation,
			CASE WHEN b.verified=f.incarnation AND f.state='ready' AND b.declaredMime=f.mime AND b.declaredSize=f.size THEN 1 ELSE 0 END AS checked
			FROM record_blob b LEFT JOIN member_file f ON b.blobCid=f.cid
			WHERE (b.blobCid,b.recordUri)>(?,?) ORDER BY b.blobCid,b.recordUri LIMIT ?`,
				after?.cid ?? "",
				after?.recordUri ?? "",
				recoveryPageSize,
			)
			.toArray();
		const last = entries.at(-1);
		const end = entries.length < recoveryPageSize;
		const next =
			last && !end ? { cid: last.cid, recordUri: last.recordUri } : null;
		if (
			next &&
			after &&
			(next.cid < after.cid ||
				(next.cid === after.cid && next.recordUri <= after.recordUri))
		)
			throw new Error("InvalidCursor");
		return { ...progress, entries, next, end };
	}

	#expected(cid: string) {
		this.#progress();
		if (!isPictureCid(cid)) throw new Error("UnexpectedPicture");
		const [row] = this.#sql
			.exec<{
				size: number;
				mime: string;
				issue: string | null;
			}>(
				"SELECT declaredSize AS size,declaredMime AS mime,issue FROM record_blob WHERE blobCid=? ORDER BY issue DESC LIMIT 1",
				cid,
			)
			.toArray();
		if (!row) throw new Error("UnexpectedPicture");
		if (row.issue) throw new Error("UnsupportedPicture");
		return { cid, size: row.size, mime: row.mime };
	}

	expected(cid: string) {
		return this.#expected(cid);
	}

	reject(cid: string, issue: string) {
		this.#expected(cid);
		this.#sql.exec(
			"UPDATE record_blob SET issue=? WHERE blobCid=?",
			issue,
			cid,
		);
	}

	// A failed recheck removes the positive evidence. A later repair must
	// be covered by a fresh manifest pass, even for a shared CID.
	unverify(file: MediaFile) {
		this.#storage.transactionSync(() => {
			this.#progress();
			const changed = this.#sql.exec(
				"UPDATE record_blob SET verified=NULL WHERE blobCid=? AND verified=?",
				file.cid,
				file.incarnation,
			);
			if (changed.rowsWritten)
				this.#sql.exec(
					"UPDATE member_recovery SET matched=0,afterCid=NULL,afterUri=NULL WHERE id=1",
				);
		});
	}

	reserve(cid: string): MediaFile & { write: boolean } {
		return this.#storage.transactionSync(() => {
			const picture = this.#expected(cid);
			const { size, mime } = picture;
			const [old] = this.#sql
				.exec<
					MediaFile & { state: string }
				>("SELECT * FROM member_file WHERE cid=?", cid)
				.toArray();
			if (old) {
				if (
					old.size !== size ||
					old.mime !== mime ||
					!["ready", "writing"].includes(old.state)
				)
					throw new Error("MediaConflict");
				const write = !this.#sql
					.exec(
						"SELECT 1 FROM record_blob WHERE blobCid=? AND verified=? LIMIT 1",
						cid,
						old.incarnation,
					)
					.toArray().length;
				return { ...picture, incarnation: old.incarnation, write };
			}
			// Restoration charges the exact live totals even above today's allowance.
			this.#sql
				.exec(
					`UPDATE member_media SET usedBytes=usedBytes+?,usedObjects=usedObjects+1
				WHERE id=1 AND usedBytes<=? AND usedObjects<? RETURNING 1`,
					size,
					Number.MAX_SAFE_INTEGER - size,
					Number.MAX_SAFE_INTEGER,
				)
				.one();
			const incarnation = crypto.randomUUID();
			this.#sql.exec(
				"INSERT INTO member_file(cid,incarnation,size,mime,state,everReferenced) VALUES(?,?,?,?,'writing',1)",
				cid,
				incarnation,
				size,
				mime,
			);
			return { ...picture, incarnation, write: true };
		});
	}

	confirm(file: MediaFile) {
		this.#storage.transactionSync(() => {
			const { cid, incarnation } = file;
			const { size, mime } = this.#expected(cid);
			const [current] = this.#sql
				.exec(
					"SELECT state FROM member_file WHERE cid=? AND incarnation=? AND size=? AND mime=?",
					cid,
					incarnation,
					size,
					mime,
				)
				.toArray();
			if (!current || !["ready", "writing"].includes(String(current.state)))
				throw new Error("RecoveryChanged");
			if (current.state === "writing")
				this.#sql.exec(
					"UPDATE member_file SET state='ready',writeUntil=0 WHERE cid=?",
					cid,
				);
			this.#sql.exec(
				"UPDATE record_blob SET verified=? WHERE blobCid=?",
				incarnation,
				cid,
			);
		});
	}

	advance(manifest: ManifestPage, files: MediaFile[]) {
		return this.#storage.transactionSync(() => {
			const { verifiedThrough } = this.#progress();
			if (!same(verifiedThrough, manifest.after))
				throw new Error("InvalidCursor");
			const { entries, next, end } = this.page(verifiedThrough);
			if (
				manifest.end !== end ||
				entries.length !== manifest.entries.length ||
				files.length !== entries.length
			)
				throw new Error("ManifestMismatch");
			for (const [i, row] of entries.entries()) {
				const item = manifest.entries[i],
					file = files[i];
				if (
					!item ||
					!same(row, item) ||
					item.recordCid !== row.recordCid ||
					item.size !== row.size ||
					item.mimeType !== row.mimeType
				)
					throw new Error("ManifestMismatch");
				if (
					!row.checked ||
					row.issue ||
					row.incarnation !== file?.incarnation ||
					file.cid !== row.cid
				)
					throw new Error("RecoveryIncomplete");
			}
			this.#sql.exec(
				"UPDATE member_recovery SET matched=matched+?,afterCid=?,afterUri=?,complete=? WHERE id=1",
				entries.length,
				next?.cid ?? null,
				next?.recordUri ?? null,
				end ? 1 : 0,
			);
			if (end) {
				complete(this.#sql);
				this.#sql.exec(
					`UPDATE member_file SET due=CASE WHEN EXISTS(
					SELECT 1 FROM record_blob WHERE blobCid=member_file.cid) THEN NULL
					ELSE max(?,coalesce(due,0),coalesce((SELECT max(expires) FROM member_stage WHERE member_stage.cid=member_file.cid),0)+?) END`,
					Date.now() + grace,
					grace,
				);
				this.#sql.exec("UPDATE member_media SET phase='sealed' WHERE id=1");
			}
			return { sealed: end, next };
		});
	}
}
