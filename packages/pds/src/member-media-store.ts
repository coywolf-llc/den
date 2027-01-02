import { initializeActivity } from "./member-activity";
import { RpcTarget } from "cloudflare:workers";
import { permissionsFor } from "@coywolf/den-oauth-provider";
import {
	grace,
	mediaQuota,
	stageLifetime,
	type MediaFile,
	type MediaQuota,
	type MemberMedia,
} from "./member-media-storage";

export { grace };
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
		// Keep existing import rows invisible. A previous build may still try
		// to reopen a dirty index by updating indexedHead alone.
		const columns = (table: string) =>
			new Set(
				sql
					.exec(`PRAGMA table_info(${table})`)
					.toArray()
					.map((row) => row.name),
			);
		if (!columns("member_media").has("indexedGeneration")) {
			sql.exec(
				"ALTER TABLE member_media ADD COLUMN indexedGeneration INTEGER NOT NULL DEFAULT 0",
			);
			sql.exec("UPDATE member_media SET indexedGeneration=generation");
		}
		if (!columns("member_media").has("retired"))
			sql.exec(
				"ALTER TABLE member_media ADD COLUMN retired INTEGER NOT NULL DEFAULT 0",
			);
		// NULL means the history of this incarnation is unknown. Only a
		// fresh upload reservation can establish that it has never been named.
		if (!columns("member_file").has("everReferenced"))
			sql.exec(
				"ALTER TABLE member_file ADD COLUMN everReferenced INTEGER CHECK(everReferenced IN (0,1))",
			);
		const refs = columns("record_blob");
		if (!refs.has("issue"))
			sql.exec("ALTER TABLE record_blob ADD COLUMN issue TEXT");
		if (!refs.has("verified"))
			sql.exec("ALTER TABLE record_blob ADD COLUMN verified TEXT");
		if (!refs.has("recordCid"))
			sql.exec("ALTER TABLE record_blob ADD COLUMN recordCid TEXT");
		if (!refs.has("declaredSize"))
			sql.exec("ALTER TABLE record_blob ADD COLUMN declaredSize INTEGER");
		if (!refs.has("declaredMime"))
			sql.exec("ALTER TABLE record_blob ADD COLUMN declaredMime TEXT");
		if (!refs.has("visible"))
			sql.exec(
				"ALTER TABLE record_blob ADD COLUMN visible INTEGER NOT NULL DEFAULT 0 CHECK(visible IN (0,1))",
			);
		sql.exec(`
			CREATE INDEX IF NOT EXISTS member_public ON record_blob(blobCid) WHERE visible=1;
			CREATE INDEX IF NOT EXISTS member_record_cid ON record_blob(recordCid);
			-- Both signed publication and private import insert references.
			-- The fact survives removal of the last reference, even on reset.
			CREATE TRIGGER IF NOT EXISTS member_first_reference AFTER INSERT ON record_blob BEGIN
				UPDATE member_file SET everReferenced=1 WHERE cid=NEW.blobCid AND everReferenced IS NOT 1;
			END;
			CREATE TRIGGER IF NOT EXISTS member_old_writer AFTER UPDATE OF phase ON member_media
			WHEN NEW.phase='ready' AND NEW.generation<>NEW.indexedGeneration BEGIN
				UPDATE member_media SET phase='closed' WHERE id=1;
			END;
		`);
		initializeRecovery(sql);
		initializeActivity(sql);
		// Never infer an empty reference set for an existing repository.
		sql.exec(
			`INSERT OR IGNORE INTO member_media(id,placement,phase)
			SELECT 1,?,CASE WHEN active=1 AND root_cid IS NULL AND rev IS NULL THEN 'ready' ELSE 'closed' END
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

function initializeRecovery(sql: SqlStorage) {
	sql.exec(`
		CREATE TABLE IF NOT EXISTS member_recovery (
			id INTEGER PRIMARY KEY CHECK(id=1), importId TEXT NOT NULL,
			head TEXT NOT NULL, rev TEXT NOT NULL, generation INTEGER NOT NULL,
			total INTEGER NOT NULL, matched INTEGER NOT NULL DEFAULT 0,
			afterCid TEXT, afterUri TEXT, complete INTEGER NOT NULL DEFAULT 0
		);
		CREATE INDEX IF NOT EXISTS member_inventory ON record_blob(blobCid,recordUri);
		CREATE TRIGGER IF NOT EXISTS member_forget_recovery AFTER UPDATE OF generation ON member_media
		WHEN NEW.generation<>OLD.generation BEGIN
			DELETE FROM member_recovery;
		END;
		CREATE TRIGGER IF NOT EXISTS member_discard_seal AFTER DELETE ON member_recovery BEGIN
			UPDATE member_media SET phase='closed' WHERE id=1;
		END;
		CREATE TRIGGER IF NOT EXISTS member_retired BEFORE UPDATE OF root_cid,rev ON repo_state
		WHEN EXISTS(SELECT 1 FROM member_media WHERE retired=1)
		BEGIN SELECT RAISE(ABORT,'WriterRetired'); END;
	`);
	// An older writer can change a block or a reference before updating
	// repo_state. Keep the entire private snapshot immutable until activation.
	for (const table of ["blocks", "record_blob", "member_file"]) {
		for (const action of ["INSERT", "UPDATE", "DELETE"]) {
			const columns =
				action !== "UPDATE"
					? ""
					: table === "record_blob"
						? " OF blobCid,recordUri,recordCid,declaredMime,declaredSize,visible"
						: table === "member_file"
							? " OF cid,incarnation,mime,size,state"
							: "";
			let checked = "";
			if (table === "member_file") {
				const cid = action === "INSERT" ? "NEW.cid" : "OLD.cid";
				const changed =
					action === "UPDATE"
						? "NEW.incarnation<>OLD.incarnation OR NEW.cid<>OLD.cid OR "
						: "";
				checked = ` AND (${changed}EXISTS(SELECT 1 FROM record_blob WHERE blobCid=${cid} AND verified IS NOT NULL))`;
			}
			sql.exec(`CREATE TRIGGER IF NOT EXISTS recovery_${table}_${action}
				AFTER ${action}${columns} ON ${table} WHEN EXISTS(SELECT 1 FROM member_recovery)${checked}
				BEGIN DELETE FROM member_recovery; END;`);
		}
	}
}

export function mediaHead(sql: SqlStorage) {
	const row = sql
		.exec<{
			active: number;
			head: string | null;
			rev: string | null;
			generation: number;
			ready: number;
		}>(
			`
		SELECT r.active,r.root_cid AS head,r.rev,m.generation,
		  (m.retired=0 AND m.phase='ready' AND m.indexedHead IS r.root_cid AND m.indexedGeneration=m.generation) AS ready
		FROM repo_state r JOIN member_media m ON m.id=r.id WHERE r.id=1`,
		)
		.one();
	if (row.active === 0) return null;
	if (row.active !== 1 || row.ready !== 1) throw new Error("MediaUnavailable");
	return row;
}

export function isPictureCid(value: unknown): value is string {
	return (
		typeof value === "string" && /^bafkrei[a-z2-7]{51}[aeimquy4]$/.test(value)
	);
}

const eligible = `protected=0 AND writeUntil<=?
	AND (state='deleting' OR (state IN ('ready','writing') AND due<=?))
	AND NOT EXISTS(SELECT 1 FROM member_stage WHERE member_stage.cid=member_file.cid)
	AND NOT EXISTS(SELECT 1 FROM record_blob WHERE blobCid=member_file.cid)`;

const ready = `SELECT 1 FROM member_media m JOIN repo_state r ON m.id=r.id
	WHERE m.id=1 AND r.active=1 AND m.retired=0 AND m.phase='ready' AND m.indexedHead IS r.root_cid AND m.indexedGeneration=m.generation`;

// Look only as far as the next regular cleanup. Match both kinds of work
// inventory can do, including a claim left behind by a stopped collector.
// CROSS JOIN starts at the few stages. SQLite would otherwise read every
// picture of the account, and this runs after each upload and publication.
export function nextMediaAlarm(
	sql: SqlStorage,
	cleanup: number,
	failed = false,
) {
	if (!sql.exec(ready).toArray().length) return cleanup;
	const now = Date.now();
	const retry = now + (failed ? 60_000 : 1000);
	// Stop at the first expired draft instead of recounting an entire
	// backlog after every batch.
	if (
		sql
			.exec(
				`SELECT 1 FROM member_stage CROSS JOIN member_file USING(cid)
		WHERE expires<=? AND writeUntil<=? AND (state='ready' OR (state='writing' AND due<=?))
		LIMIT 1`,
				now,
				now,
				now,
			)
			.toArray().length
	)
		return retry;
	const { next } = sql
		.exec<{ next: number | null }>(
			`SELECT min(at) AS next FROM (
			SELECT max(expires,writeUntil,CASE WHEN state='writing' THEN due ELSE 0 END) AS at
			FROM member_stage CROSS JOIN member_file USING(cid)
			WHERE expires<=? AND state IN ('writing','ready')
			UNION ALL
			SELECT max(writeUntil,CASE WHEN state='deleting' THEN 0 ELSE due END)
			FROM member_file WHERE ${eligible}
		)`,
			cleanup,
			cleanup,
			cleanup,
		)
		.one();
	return next !== null && next <= now
		? retry
		: Math.min(cleanup, next ?? cleanup);
}

// Only the confirmed Worker can acquire this facet. All decisions are local,
// synchronous SQLite operations. No bucket binding or file bytes cross RPC.
export class MemberMediaStore extends RpcTarget {
	readonly #storage: DurableObjectStorage;
	readonly #sql: SqlStorage;
	readonly #did: string;
	readonly #config: MemberMedia;
	readonly #schedule?: () => Promise<void>;
	constructor(
		storage: DurableObjectStorage,
		did: string,
		config: MemberMedia,
		schedule?: () => Promise<void>,
	) {
		super();
		this.#storage = storage;
		this.#sql = storage.sql;
		this.#did = did;
		this.#config = config;
		this.#schedule = schedule;
	}

	#ready() {
		return this.#sql.exec(ready).toArray().length === 1;
	}

	authority(grant: MediaGrant): Failure | null {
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
		return this.#ready() ? null : "MediaClosed";
	}

	check(grant: MediaGrant, mime?: string): Failure | null {
		const error = this.authority(grant);
		if (error) return error;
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
		return null;
	}

	async reserve(
		grant: MediaGrant,
		picture: Picture,
		quota: MediaQuota,
	): Promise<Reservation> {
		const result = this.#storage.transactionSync((): Reservation => {
			const { cid, size, mime, intent } = picture;
			const error = this.check(grant, mime);
			if (error) return { error };
			const { maxBytes, maxObjects } = mediaQuota(quota);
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
			if (
				!Number.isSafeInteger(size) ||
				size < 1 ||
				size > this.#config.limits.maxFileBytes
			)
				return { error: "MediaQuota" };
			if (this.#otherWriter(cid)) return { error: "MediaBusy" };
			// Even an unrestricted account must be able to report exact totals.
			const bytes =
				maxBytes === "unlimited" ? Number.MAX_SAFE_INTEGER : maxBytes;
			const objects =
				maxObjects === "unlimited" ? Number.MAX_SAFE_INTEGER : maxObjects;
			const charged = this.#sql
				.exec(
					`UPDATE member_media SET usedBytes=usedBytes+?,usedObjects=usedObjects+1
				WHERE id=1 AND usedBytes<=? AND usedObjects<? RETURNING 1`,
					size,
					bytes - size,
					objects,
				)
				.toArray();
			if (!charged.length) return { error: "MediaQuota" };
			const incarnation = crypto.randomUUID();
			this.#sql.exec(
				"INSERT INTO member_file(cid,incarnation,size,mime,state,writeUntil,everReferenced) VALUES(?,?,?,?,'writing',?,0)",
				cid,
				incarnation,
				size,
				mime,
				Date.now() + writeWindow,
			);
			this.#stage(picture, 0);
			return { file: { cid, size, mime, incarnation }, write: true };
		});
		// An interrupted PUT may never reach settlement.
		if (this.#schedule && "write" in result && result.write)
			await this.#schedule();
		return result;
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

	#stage({ intent, cid }: Picture, everReferenced: number | null) {
		const seconds =
			everReferenced === 0 ? this.#config.limits.maxDraftSeconds : undefined;
		const expires =
			Date.now() + (seconds === undefined ? stageLifetime : seconds * 1000);
		this.#sql.exec(
			`INSERT INTO member_stage(intent,cid,expires) VALUES(?,?,?)
			ON CONFLICT(intent) DO UPDATE SET expires=excluded.expires`,
			intent,
			cid,
			expires,
		);
		if (seconds === undefined)
			this.#sql.exec(
				"UPDATE member_file SET due=max(coalesce(due,0),?) WHERE cid=?",
				expires + grace,
				cid,
			);
		else
			this.#sql.exec(
				"UPDATE member_file SET due=(SELECT max(expires) FROM member_stage WHERE cid=?) WHERE cid=?",
				cid,
				cid,
			);
	}

	// A successful PUT or an exact read of the sole immutable incarnation
	// settles physical storage even if the authorizing grant just ended.
	async settle(
		grant: MediaGrant,
		file: MediaFile,
		intent: string,
	): Promise<Failure | null> {
		const result = this.#storage.transactionSync((): Failure | null => {
			// A PUT begun before deactivation may finish during the pause.
			// Keep it private and charged until the next active retry.
			if (!this.#ready()) return "MediaClosed";
			const { cid, incarnation, mime } = file;
			const [current] = this.#sql
				.exec<{ everReferenced: number | null }>(
					`UPDATE member_file SET state='ready',writeUntil=0
				WHERE cid=? AND incarnation=? AND state IN ('writing','ready') RETURNING everReferenced`,
					cid,
					incarnation,
				)
				.toArray();
			if (!current) return "MediaBusy";
			const error = this.check(grant, mime) ?? this.#checkStage(intent, cid);
			if (error) return error;
			this.#stage({ ...file, intent }, current.everReferenced);
			return null;
		});
		if (this.#schedule && result === null) await this.#schedule();
		return result;
	}

	publicFile(cid: string) {
		const head = mediaHead(this.#sql);
		if (!head || !isPictureCid(cid)) return null;
		const [file] = this.#sql
			.exec<MediaFile & { state: string; valid: number }>(
				`
			SELECT b.blobCid AS cid,f.incarnation,f.size,f.mime,f.state,
			(b.recordCid IS NOT NULL AND b.declaredSize=f.size AND b.declaredMime=f.mime) AS valid
			FROM record_blob b LEFT JOIN member_file f ON f.cid=b.blobCid
			WHERE b.blobCid=? AND b.visible=1 LIMIT 1`,
				cid,
			)
			.toArray();
		if (!file) return null;
		if (!file.valid || file.state !== "ready")
			throw new Error("MediaUnavailable");
		return {
			cid,
			incarnation: file.incarnation,
			size: file.size,
			mime: file.mime,
			generation: head.generation,
		};
	}

	// Each page starts after a CID, not at a head. A transfer can then finish
	// while the member keeps posting.
	listPublic(limit: number, cursor?: string) {
		if (!mediaHead(this.#sql)) return null;
		if (cursor !== undefined && !isPictureCid(cursor))
			return { error: "InvalidCursor" as const };
		if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
			throw new Error("Invalid limit");
		// A missing file row must fail the page, never disappear in an inner join.
		const rows = this.#sql
			.exec<{ cid: string; valid: number }>(
				`
			SELECT b.blobCid AS cid, min(CASE WHEN b.recordCid IS NOT NULL AND f.state='ready'
				AND b.declaredSize=f.size AND b.declaredMime=f.mime THEN 1 ELSE 0 END) AS valid
			FROM record_blob b LEFT JOIN member_file f ON f.cid=b.blobCid
			WHERE b.visible=1 AND b.blobCid>? GROUP BY b.blobCid ORDER BY b.blobCid LIMIT ?`,
				cursor ?? "",
				limit + 1,
			)
			.toArray();
		const cids = rows.slice(0, limit).map(({ cid, valid }) => {
			if (!valid || !isPictureCid(cid)) throw new Error("MediaUnavailable");
			return cid;
		});
		return {
			cids,
			...(rows.length > limit ? { cursor: cids[cids.length - 1] } : {}),
		};
	}

	// One statement observes the same instant for reservations, leases and
	// claimed deletes. Expired stages no longer consume a stage slot.
	usage() {
		const usage = this.#sql
			.exec<{
				usedBytes: number;
				usedObjects: number;
				activeStages: number;
				pendingDeletes: number;
			}>(
				`SELECT usedBytes,usedObjects,
			(SELECT count(*) FROM member_stage WHERE expires>?) AS activeStages,
			(SELECT count(*) FROM member_file WHERE state='deleting') AS pendingDeletes
			FROM member_media WHERE id=1`,
				Date.now(),
			)
			.one();
		if (Object.values(usage).some((n) => !Number.isSafeInteger(n) || n < 0))
			throw new Error("MediaUnavailable");
		return usage;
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
			// An already claimed, unreferenced delete can finish after a pause.
			// Leave its claim for the active collector to confirm on retry.
			if (!this.#ready()) return false;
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
