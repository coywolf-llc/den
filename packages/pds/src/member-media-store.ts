import { RpcTarget } from "cloudflare:workers";
import { permissionsFor } from "@coywolf/den-oauth-provider";
import type { MediaFile, MemberMedia } from "./member-media-storage";

const day = 86_400_000;
const grace = 2 * day;
export const mediaDeadlineMs = 10_000;
// Allow five seconds beyond the Worker deadline for an in-flight PUT.
// Expiring this window releases only the writer, never the charge.
const writeWindow = mediaDeadlineMs + 5_000;

export type MediaGrant = {
	accessToken: string;
	clientId: string;
	dpopJkt: string;
	scope: string;
	end: number;
};

type Picture = Omit<MediaFile, "incarnation"> & { intent: string };
type Failure =
	| "InvalidGrant"
	| "InsufficientScope"
	| "MediaClosed"
	| "MediaConflict"
	| "MediaQuota"
	| "MediaBusy";
type Reservation = { error: Failure } | { file: MediaFile; write: boolean };

export function initializeMedia(
	storage: DurableObjectStorage,
	namespace: string,
) {
	const sql = storage.sql;
	storage.transactionSync(() => {
		sql.exec(`
			CREATE TABLE IF NOT EXISTS member_media (
				id INTEGER PRIMARY KEY CHECK(id=1),
				placement TEXT NOT NULL,
				phase TEXT NOT NULL CHECK(phase IN ('closed','sealed','ready')),
				generation INTEGER NOT NULL DEFAULT 0,
				indexedHead TEXT,
				usedBytes INTEGER NOT NULL DEFAULT 0 CHECK(usedBytes>=0),
				usedObjects INTEGER NOT NULL DEFAULT 0 CHECK(usedObjects>=0)
			);
			CREATE TABLE IF NOT EXISTS member_file (
				cid TEXT PRIMARY KEY,
				incarnation TEXT NOT NULL UNIQUE,
				size INTEGER NOT NULL CHECK(size>0),
				mime TEXT NOT NULL,
				state TEXT NOT NULL CHECK(state IN ('writing','ready','deleting','hold')),
				writeUntil INTEGER NOT NULL DEFAULT 0,
				due INTEGER,
				protected INTEGER NOT NULL DEFAULT 0 CHECK(protected IN (0,1))
			);
			CREATE INDEX IF NOT EXISTS member_file_due ON member_file(state,due);
			CREATE INDEX IF NOT EXISTS member_file_writer ON member_file(writeUntil);
			CREATE TABLE IF NOT EXISTS member_stage (
				intent TEXT PRIMARY KEY,
				cid TEXT NOT NULL,
				expires INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS member_stage_expiry ON member_stage(expires);
			CREATE INDEX IF NOT EXISTS member_stage_cid ON member_stage(cid);
			CREATE TRIGGER IF NOT EXISTS member_media_dirty
			AFTER UPDATE OF root_cid,rev ON repo_state BEGIN
				UPDATE member_media SET phase='closed',generation=generation+1 WHERE id=1;
			END;
		`);
		// Never infer an empty reference set for an existing repository.
		sql.exec(
			`INSERT OR IGNORE INTO member_media(id,placement,phase)
			SELECT 1,?,CASE WHEN root_cid IS NULL AND rev IS NULL THEN 'ready' ELSE 'closed' END
			FROM repo_state WHERE id=1
			AND NOT EXISTS(SELECT 1 FROM member_file)
			AND NOT EXISTS(SELECT 1 FROM member_stage)`,
			namespace,
		);
		if (
			sql.exec("SELECT placement FROM member_media WHERE id=1").one()
				.placement !== namespace
		)
			throw new Error("Media placement changed");
	});
}

const eligible = `protected=0 AND writeUntil<=?
	AND (state='deleting' OR (state IN ('ready','writing') AND due<=?))
	AND NOT EXISTS(SELECT 1 FROM member_stage WHERE member_stage.cid=member_file.cid)
	AND NOT EXISTS(SELECT 1 FROM record_blob WHERE blobCid=member_file.cid)`;

// Only the confirmed Worker can acquire this facet. All decisions are local,
// synchronous SQLite operations. No bucket binding or file bytes cross RPC.
export class MemberMediaStore extends RpcTarget {
	readonly #storage: DurableObjectStorage;
	readonly #sql: SqlStorage;
	readonly #did: string;
	readonly #config: MemberMedia;
	constructor(storage: DurableObjectStorage, did: string, config: MemberMedia) {
		super();
		this.#storage = storage;
		this.#sql = storage.sql;
		this.#did = did;
		this.#config = config;
	}

	#ready() {
		return (
			this.#sql
				.exec(
					`SELECT 1 FROM member_media m JOIN repo_state r ON m.id=r.id
			WHERE m.id=1 AND r.active=1 AND m.phase='ready' AND m.indexedHead IS r.root_cid`,
				)
				.toArray().length === 1
		);
	}

	check(grant: MediaGrant, mime?: string): Failure | null {
		const now = Date.now();
		if (
			grant.clientId !== this.#config.clientId ||
			!grant.dpopJkt ||
			!(now < grant.end) ||
			!this.#sql
				.exec(
					`SELECT 1 FROM oauth_tokens WHERE access_token=? AND sub=? AND client_id=?
			AND dpop_jkt=? AND scope=? AND revoked=0 AND access_expires_at>? AND refresh_expires_at>?
			AND grant_id IS NOT NULL`,
					grant.accessToken,
					this.#did,
					grant.clientId,
					grant.dpopJkt,
					grant.scope,
					now,
					now,
				)
				.toArray().length
		)
			return "InvalidGrant";
		// transition:generic alone is insufficient for managed pictures.
		const permissions = permissionsFor(
			grant.scope
				.split(" ")
				.filter((s) => s.startsWith("blob:") || s.startsWith("blob?"))
				.join(" "),
		);
		if (
			!(mime ? [mime] : ["image/jpeg", "image/png"]).some((mime) =>
				permissions.allowsBlob({ mime }),
			)
		)
			return "InsufficientScope";
		return this.#ready() ? null : "MediaClosed";
	}

	reserve(grant: MediaGrant, picture: Picture): Reservation {
		return this.#storage.transactionSync((): Reservation => {
			const { cid, size, mime, intent } = picture;
			const error = this.check(grant, mime);
			if (error) return { error };
			const { limits } = this.#config;
			const stageError = this.#checkStage(intent, cid);
			if (stageError) return { error: stageError };
			const [existing] = this.#sql
				.exec("SELECT * FROM member_file WHERE cid=?", cid)
				.toArray();
			if (existing) {
				if (existing.state !== "ready" && existing.state !== "writing")
					return { error: "MediaBusy" };
				if (existing.size !== size || existing.mime !== mime)
					return { error: "MediaConflict" };
				return {
					file: {
						cid,
						size,
						mime,
						incarnation: existing.incarnation as string,
					},
					write: false,
				};
			}
			if (size > limits.maxFileBytes) return { error: "MediaQuota" };
			if (this.#otherWriter(cid)) return { error: "MediaBusy" };
			const charged = this.#sql
				.exec(
					`UPDATE member_media SET usedBytes=usedBytes+?,usedObjects=usedObjects+1
				WHERE id=1 AND usedBytes+?<=? AND usedObjects<? RETURNING 1`,
					size,
					size,
					limits.maxBytes,
					limits.maxObjects,
				)
				.toArray();
			if (!charged.length) return { error: "MediaQuota" };
			const incarnation = crypto.randomUUID();
			this.#sql.exec(
				"INSERT INTO member_file(cid,incarnation,size,mime,state,writeUntil) VALUES(?,?,?,?,'writing',?)",
				cid,
				incarnation,
				size,
				mime,
				Date.now() + writeWindow,
			);
			this.#stage(picture);
			return { file: { cid, size, mime, incarnation }, write: true };
		});
	}

	#otherWriter(cid: string) {
		return (
			this.#sql
				.exec(
					"SELECT 1 FROM member_file WHERE writeUntil>? AND cid<>? LIMIT 1",
					Date.now(),
					cid,
				)
				.toArray().length > 0
		);
	}

	// The GET yielded to other uploads and collection. Reclaim this exact
	// incarnation before retrying a conditional PUT, without charging again.
	retryWrite(
		grant: MediaGrant,
		file: MediaFile,
		intent: string,
	): Failure | null {
		return this.#storage.transactionSync(() => {
			const { cid, incarnation, mime, size } = file;
			const error = this.check(grant, mime) ?? this.#checkStage(intent, cid);
			if (error) return error;
			if (this.#otherWriter(cid)) return "MediaBusy";
			const rows = this.#sql
				.exec(
					`UPDATE member_file SET writeUntil=?
				WHERE cid=? AND incarnation=? AND size=? AND mime=? AND state IN ('writing','ready')
				RETURNING 1`,
					Date.now() + writeWindow,
					cid,
					incarnation,
					size,
					mime,
				)
				.toArray();
			return rows.length ? null : "MediaBusy";
		});
	}

	#checkStage(intent: string, cid: string): Failure | null {
		const now = Date.now();
		const [stage] = this.#sql
			.exec<{
				cid: string;
				expires: number;
			}>("SELECT cid,expires FROM member_stage WHERE intent=?", intent)
			.toArray();
		if (stage && stage.cid !== cid) return "MediaConflict";
		if (stage && stage.expires > now) return null;
		const { n } = this.#sql
			.exec<{
				n: number;
			}>("SELECT count(*) AS n FROM member_stage WHERE expires>?", now)
			.one();
		return n < this.#config.limits.maxStages ? null : "MediaQuota";
	}

	#stage({ intent, cid }: Picture) {
		const expires = Date.now() + day;
		this.#sql.exec(
			`INSERT INTO member_stage(intent,cid,expires) VALUES(?,?,?)
			ON CONFLICT(intent) DO UPDATE SET expires=excluded.expires`,
			intent,
			cid,
			expires,
		);
		this.#sql.exec(
			"UPDATE member_file SET due=max(coalesce(due,0),?) WHERE cid=?",
			expires + grace,
			cid,
		);
	}

	// A successful PUT or an exact read of the sole immutable incarnation
	// settles physical storage even if the authorizing grant just ended.
	settle(grant: MediaGrant, file: MediaFile, intent: string): Failure | null {
		return this.#storage.transactionSync(() => {
			const { cid, incarnation, mime } = file;
			if (
				!this.#sql
					.exec(
						`UPDATE member_file SET state='ready',writeUntil=0
				WHERE cid=? AND incarnation=? AND state IN ('writing','ready') RETURNING 1`,
						cid,
						incarnation,
					)
					.toArray().length
			)
				return "MediaBusy";
			const error = this.check(grant, mime) ?? this.#checkStage(intent, cid);
			if (error) return error;
			this.#stage({ ...file, intent });
			return null;
		});
	}

	inventory(): MediaFile[] {
		return this.#storage.transactionSync(() => {
			if (!this.#ready()) return [];
			const limit = this.#config.limits.collectionLimit;
			const now = Date.now();
			this.#sql.exec(
				`DELETE FROM member_stage WHERE intent IN (
				SELECT intent FROM member_stage JOIN member_file USING(cid)
				WHERE expires<=? AND writeUntil<=? AND (state='ready' OR (state='writing' AND due<=?))
				ORDER BY expires LIMIT ?)`,
				now,
				now,
				now,
				limit,
			);
			return this.#sql
				.exec<MediaFile>(
					`SELECT cid,incarnation,size,mime FROM member_file WHERE ${eligible}
				ORDER BY due,cid LIMIT ?`,
					now,
					now,
					limit,
				)
				.toArray();
		});
	}

	claim(file: MediaFile): boolean {
		return this.#storage.transactionSync(
			() =>
				this.#ready() &&
				this.#sql
					.exec(
						`UPDATE member_file SET state='deleting' WHERE cid=? AND incarnation=? AND ${eligible} RETURNING 1`,
						file.cid,
						file.incarnation,
						Date.now(),
						Date.now(),
					)
					.toArray().length === 1,
		);
	}

	deleted(file: MediaFile): boolean {
		return this.#storage.transactionSync(() => {
			const [removed] = this.#sql
				.exec(
					"DELETE FROM member_file WHERE cid=? AND incarnation=? AND state='deleting' RETURNING size",
					file.cid,
					file.incarnation,
				)
				.toArray();
			if (!removed) return false;
			this.#sql.exec(
				"UPDATE member_media SET usedBytes=usedBytes-?,usedObjects=usedObjects-1 WHERE id=1",
				removed.size,
			);
			return true;
		});
	}
}
