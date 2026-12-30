import { activateMember } from "../member-recovery-store";
import { CID } from "@atproto/lex-data";
import { BlockMap, type CommitData } from "@atproto/repo";
import { ReadableBlockstore, type RepoStorage } from "@atproto/repo";

// Raise this when the importer learns to index another reference format.
// A lower stored value means record_blob may be missing references.
const BLOB_INDEX_VERSION = 1;

/**
 * SQLite-backed repository storage for Cloudflare Durable Objects.
 *
 * Implements the RepoStorage interface from @atproto/repo, storing blocks
 * in a SQLite database within a Durable Object.
 */
export class SqliteRepoStorage
	extends ReadableBlockstore
	implements RepoStorage
{
	private sql: SqlStorage;
	constructor(
		readonly durable: DurableObjectStorage,
		readonly managedMedia = false,
	) {
		super();
		this.sql = durable.sql;
	}

	/**
	 * Initialize the database schema. Should be called once on DO startup.
	 * @param initialActive - Whether the account should start in active state (default true)
	 */
	initSchema(initialActive: boolean = true): void {
		this.sql.exec(`
			-- Block storage (MST nodes + record blocks)
			CREATE TABLE IF NOT EXISTS blocks (
				cid TEXT PRIMARY KEY,
				bytes BLOB NOT NULL,
				rev TEXT NOT NULL
			);

			CREATE INDEX IF NOT EXISTS idx_blocks_rev ON blocks(rev);

			-- Repo state (single row)
			CREATE TABLE IF NOT EXISTS repo_state (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				root_cid TEXT,
				rev TEXT,
				seq INTEGER NOT NULL DEFAULT 0,
				active INTEGER NOT NULL DEFAULT 1,
				email TEXT,
				blob_index INTEGER NOT NULL DEFAULT 0
			);

			-- Initialize with empty state if not exists
			INSERT OR IGNORE INTO repo_state (id, root_cid, rev, seq, active)
			VALUES (1, NULL, NULL, 0, ${initialActive ? 1 : 0});

			-- Firehose events (sequenced commit log)
			CREATE TABLE IF NOT EXISTS firehose_events (
				seq INTEGER PRIMARY KEY AUTOINCREMENT,
				event_type TEXT NOT NULL,
				payload BLOB NOT NULL,
				created_at TEXT NOT NULL DEFAULT (datetime('now'))
			);

			CREATE INDEX IF NOT EXISTS idx_firehose_created_at ON firehose_events(created_at);

			-- Track blob references in records (populated during importRepo)
			CREATE TABLE IF NOT EXISTS record_blob (
				recordUri TEXT NOT NULL,
				blobCid TEXT NOT NULL,
				PRIMARY KEY (recordUri, blobCid)
			);

			CREATE INDEX IF NOT EXISTS idx_record_blob_cid ON record_blob(blobCid);

			-- Track successfully imported blobs (populated during uploadBlob)
			CREATE TABLE IF NOT EXISTS imported_blobs (
				cid TEXT PRIMARY KEY,
				size INTEGER NOT NULL,
				mimeType TEXT,
				createdAt TEXT NOT NULL DEFAULT (datetime('now'))
			);

			-- Collection name cache (for describeRepo)
			CREATE TABLE IF NOT EXISTS collections (
				collection TEXT PRIMARY KEY
			);
		`);

		// Migration: add email column for existing databases
		try {
			this.sql.exec("ALTER TABLE repo_state ADD COLUMN email TEXT");
		} catch {
			// Column already exists
		}

		// Migration: an import before this column existed left legacy image
		// references out of record_blob. Zero marks that index for completion.
		try {
			this.sql.exec(
				"ALTER TABLE repo_state ADD COLUMN blob_index INTEGER NOT NULL DEFAULT 0",
			);
		} catch {
			// Column already exists
		}
	}

	/**
	 * Get the current root CID of the repository.
	 */
	async getRoot(): Promise<CID | null> {
		const rows = this.sql
			.exec("SELECT root_cid FROM repo_state WHERE id = 1")
			.toArray();
		if (rows.length === 0 || !rows[0]?.root_cid) {
			return null;
		}
		return CID.parse(rows[0]!.root_cid as string);
	}

	/**
	 * Get the current revision string.
	 */
	async getRev(): Promise<string | null> {
		const rows = this.sql
			.exec("SELECT rev FROM repo_state WHERE id = 1")
			.toArray();
		return rows.length > 0 ? ((rows[0]!.rev as string) ?? null) : null;
	}

	/**
	 * Get the raw bytes for a block by CID.
	 */
	async getBytes(cid: CID): Promise<Uint8Array | null> {
		const rows = this.sql
			.exec("SELECT bytes FROM blocks WHERE cid = ?", cid.toString())
			.toArray();
		if (rows.length === 0 || !rows[0]?.bytes) {
			return null;
		}
		// SQLite returns ArrayBuffer, convert to Uint8Array
		return new Uint8Array(rows[0]!.bytes as ArrayBuffer);
	}

	/**
	 * Check if a block exists.
	 */
	async has(cid: CID): Promise<boolean> {
		const rows = this.sql
			.exec("SELECT 1 FROM blocks WHERE cid = ? LIMIT 1", cid.toString())
			.toArray();
		return rows.length > 0;
	}

	/**
	 * Get multiple blocks at once.
	 */
	async getBlocks(cids: CID[]): Promise<{ blocks: BlockMap; missing: CID[] }> {
		const blocks = new BlockMap();
		const missing: CID[] = [];

		for (const cid of cids) {
			const bytes = await this.getBytes(cid);
			if (bytes) {
				blocks.set(cid, bytes);
			} else {
				missing.push(cid);
			}
		}

		return { blocks, missing };
	}

	/**
	 * Store a single block.
	 */
	async putBlock(cid: CID, block: Uint8Array, rev: string): Promise<void> {
		this.sql.exec(
			"INSERT OR REPLACE INTO blocks (cid, bytes, rev) VALUES (?, ?, ?)",
			cid.toString(),
			block,
			rev,
		);
	}

	/**
	 * Store multiple blocks at once.
	 */
	async putMany(blocks: BlockMap, rev: string): Promise<void> {
		this.insertBlocks(blocks, rev);
	}

	// All writes, including derived indexes, commit or roll back together.
	replaceRepository(
		blocks: BlockMap,
		root: CID,
		rev: string,
		collections: Set<string>,
		references: Map<string, string[]>,
	) {
		this.durable.transactionSync(() => {
			if (
				this.activeState() &&
				this.sql
					.exec("SELECT 1 FROM repo_state WHERE root_cid IS NOT NULL")
					.toArray().length
			)
				throw Error(
					"Repository already exists. Cannot import over existing repository.",
				);
			this.sql.exec("DELETE FROM blocks");
			this.sql.exec("DELETE FROM collections");
			this.sql.exec("DELETE FROM record_blob");
			this.insertBlocks(blocks, rev);
			for (const name of collections) this.addCollection(name);
			for (const [uri, cids] of references) this.addRecordBlobs(uri, cids);
			this.sql.exec(
				"UPDATE repo_state SET root_cid=?,rev=?,blob_index=? WHERE id=1",
				root.toString(),
				rev,
				BLOB_INDEX_VERSION,
			);
		});
	}

	private insertBlocks(blocks: BlockMap, rev: string) {
		// BlockMap keys its internal map by CID string. Its own iterator parses
		// every key into a CID, only to be turned back into the same string.
		const keyed = (blocks as unknown as { map?: Map<string, Uint8Array> }).map;
		const rows =
			keyed instanceof Map
				? keyed
				: Array.from(
						blocks,
						([cid, bytes]) => [cid.toString(), bytes] as const,
					);
		for (const [cid, bytes] of rows) {
			this.sql.exec(
				"INSERT OR REPLACE INTO blocks (cid, bytes, rev) VALUES (?, ?, ?)",
				cid,
				bytes,
				rev,
			);
		}
	}

	/**
	 * Update the repository root.
	 */
	async updateRoot(cid: CID, rev: string): Promise<void> {
		this.sql.exec(
			"UPDATE repo_state SET root_cid = ?, rev = ? WHERE id = 1",
			cid.toString(),
			rev,
		);
	}

	/**
	 * Apply a commit atomically: add new blocks, remove old blocks, update root.
	 */
	async applyCommit(commit: CommitData): Promise<void> {
		if (this.managedMedia) {
			// Lazy creation by a reader has no record operations. Every later
			// managed commit must go through the publication transaction.
			this.durable.transactionSync(() => {
				const row = this.sql
					.exec(
						`SELECT active,root_cid,rev,phase,indexedHead FROM repo_state JOIN member_media USING(id) WHERE id=1`,
					)
					.one();
				if (row.active !== 1) throw new Error("MediaClosed");
				if (row.root_cid !== null || row.rev !== null || commit.prev !== null)
					throw new Error("InvalidSwap");
				this.writeMemberBlocks(commit);
				if (row.phase === "ready" && row.indexedHead === null)
					this.finishMemberCommit(commit);
			});
			return;
		}
		this.applyBlocks(commit);
		await this.updateRoot(commit.cid, commit.rev);
	}

	writeMemberBlocks(commit: CommitData) {
		this.applyBlocks(commit);
		this.sql.exec(
			"UPDATE repo_state SET root_cid=?,rev=? WHERE id=1",
			commit.cid.toString(),
			commit.rev,
		);
	}

	finishMemberCommit(commit: CommitData) {
		this.sql
			.exec(
				`UPDATE member_media SET phase='ready',indexedHead=?,indexedGeneration=generation WHERE id=1 RETURNING id`,
				commit.cid.toString(),
			)
			.one();
	}

	private applyBlocks(commit: CommitData) {
		// Access BlockMap's internal map to avoid iterator issues in Workers environment
		const internalMap = (
			commit.newBlocks as unknown as { map: Map<string, Uint8Array> }
		).map;
		if (this.managedMedia && !internalMap)
			throw new Error("Missing commit blocks");
		if (internalMap) {
			for (const [cidStr, bytes] of internalMap) {
				this.sql.exec(
					"INSERT OR REPLACE INTO blocks (cid, bytes, rev) VALUES (?, ?, ?)",
					cidStr,
					bytes,
					commit.rev,
				);
			}
		}

		// Remove old blocks - access CidSet's internal set to avoid CID.parse shim issues
		const removedSet = (commit.removedCids as unknown as { set: Set<string> })
			.set;
		if (this.managedMedia && !removedSet)
			throw new Error("Missing block removals");
		if (removedSet) {
			for (const cidStr of removedSet) {
				// Equal records at different paths can share a leaf block.
				if (
					this.managedMedia &&
					this.sql
						.exec("SELECT 1 FROM record_blob WHERE recordCid=? LIMIT 1", cidStr)
						.toArray().length
				)
					continue;
				this.sql.exec("DELETE FROM blocks WHERE cid = ?", cidStr);
			}
		}
	}

	/**
	 * Get total storage size in bytes.
	 */
	async sizeInBytes(): Promise<number> {
		const rows = this.sql
			.exec("SELECT SUM(LENGTH(bytes)) as total FROM blocks")
			.toArray();
		return rows.length > 0 ? ((rows[0]!.total as number) ?? 0) : 0;
	}

	/**
	 * Clear all data (for testing).
	 */
	async destroy(): Promise<void> {
		if (this.managedMedia) {
			this.durable.transactionSync(() => {
				if (this.activeState() !== false) throw new Error("AccountActive");
				this.sql.exec(
					"DELETE FROM blocks; DELETE FROM collections; DELETE FROM imported_blobs; DELETE FROM record_blob",
				);
				this.sql.exec(
					"UPDATE repo_state SET root_cid=NULL,rev=NULL,blob_index=0 WHERE id=1",
				);
			});
			return;
		}
		this.sql.exec("DELETE FROM blocks");
		this.sql.exec(
			"UPDATE repo_state SET root_cid = NULL, rev = NULL WHERE id = 1",
		);
	}

	/**
	 * Count the number of blocks stored.
	 */
	async countBlocks(): Promise<number> {
		const rows = this.sql
			.exec("SELECT COUNT(*) as count FROM blocks")
			.toArray();
		return rows.length > 0 ? ((rows[0]!.count as number) ?? 0) : 0;
	}

	/**
	 * Get the activation state of the account.
	 */
	async getActive(): Promise<boolean> {
		return this.activeState() ?? true;
	}

	/** A new subscription must observe an active row in the same turn as acceptance. */
	activeState(): boolean | undefined {
		const [row] = this.sql
			.exec("SELECT active FROM repo_state WHERE id = 1")
			.toArray();
		return row && row.active === 1;
	}

	/**
	 * Set the activation state of the account.
	 */
	async setActive(active: boolean): Promise<void> {
		if (active && this.managedMedia) {
			this.durable.transactionSync(() => activateMember(this.sql));
			return;
		}
		this.sql.exec(
			"UPDATE repo_state SET active = ? WHERE id = 1",
			active ? 1 : 0,
		);
	}

	// ============================================
	// Collection Cache Methods
	// ============================================

	/**
	 * Get all cached collection names.
	 */
	getCollections(): string[] {
		const rows = this.sql
			.exec("SELECT collection FROM collections ORDER BY collection")
			.toArray();
		return rows.map((row) => row.collection as string);
	}

	/**
	 * Add a collection name to the cache (no-op if already present).
	 */
	addCollection(collection: string): void {
		this.sql.exec(
			"INSERT OR IGNORE INTO collections (collection) VALUES (?)",
			collection,
		);
	}

	/**
	 * Remove a collection name from the cache (no-op if not present).
	 */
	removeCollection(collection: string): void {
		this.sql.exec("DELETE FROM collections WHERE collection = ?", collection);
	}

	/**
	 * Check if the collections cache has been populated.
	 */
	hasCollections(): boolean {
		const rows = this.sql.exec("SELECT 1 FROM collections LIMIT 1").toArray();
		return rows.length > 0;
	}

	// ============================================
	// Blob Tracking Methods
	// ============================================

	/**
	 * Add a blob reference from a record.
	 */
	addRecordBlob(recordUri: string, blobCid: string): void {
		this.sql.exec(
			"INSERT OR IGNORE INTO record_blob (recordUri, blobCid) VALUES (?, ?)",
			recordUri,
			blobCid,
		);
	}

	/**
	 * Add multiple blob references from a record.
	 */
	addRecordBlobs(recordUri: string, blobCids: string[]): void {
		for (const cid of blobCids) {
			this.addRecordBlob(recordUri, cid);
		}
	}

	/**
	 * Remove all blob references for a record.
	 */
	removeRecordBlobs(recordUri: string): void {
		this.sql.exec("DELETE FROM record_blob WHERE recordUri = ?", recordUri);
	}

	/**
	 * Track an imported blob.
	 */
	trackImportedBlob(cid: string, size: number, mimeType: string): void {
		this.sql.exec(
			"INSERT OR REPLACE INTO imported_blobs (cid, size, mimeType) VALUES (?, ?, ?)",
			cid,
			size,
			mimeType,
		);
	}

	/**
	 * Whether record_blob holds every reference format the importer reads.
	 */
	hasCurrentBlobIndex(): boolean {
		const rows = this.sql
			.exec("SELECT blob_index FROM repo_state WHERE id = 1")
			.toArray();
		return ((rows[0]?.blob_index as number) ?? 0) >= BLOB_INDEX_VERSION;
	}

	/**
	 * Add the references an earlier importer left out and mark the index
	 * current, together. Changes nothing and returns false if the repository
	 * is no longer the one the references were read from.
	 */
	completeBlobIndex(
		root: CID | null,
		references: Map<string, string[]>,
	): boolean {
		return this.durable.transactionSync(() => {
			const rows = this.sql
				.exec("SELECT root_cid FROM repo_state WHERE id = 1")
				.toArray();
			const stored = (rows[0]?.root_cid as string | null) ?? null;
			if (stored !== (root?.toString() ?? null)) return false;
			for (const [uri, cids] of references) this.addRecordBlobs(uri, cids);
			this.sql.exec(
				"UPDATE repo_state SET blob_index = ? WHERE id = 1",
				BLOB_INDEX_VERSION,
			);
			return true;
		});
	}

	/**
	 * Check if any record references a blob CID.
	 */
	isBlobReferenced(cid: string): boolean {
		const rows = this.sql
			.exec("SELECT 1 FROM record_blob WHERE blobCid = ? LIMIT 1", cid)
			.toArray();
		return rows.length > 0;
	}

	/**
	 * Check if a blob has been imported.
	 */
	isBlobImported(cid: string): boolean {
		const rows = this.sql
			.exec("SELECT 1 FROM imported_blobs WHERE cid = ? LIMIT 1", cid)
			.toArray();
		return rows.length > 0;
	}

	/**
	 * Count expected blobs (distinct blobs referenced by records).
	 */
	countExpectedBlobs(): number {
		const rows = this.sql
			.exec("SELECT COUNT(DISTINCT blobCid) as count FROM record_blob")
			.toArray();
		return rows.length > 0 ? ((rows[0]!.count as number) ?? 0) : 0;
	}

	/**
	 * Count imported blobs.
	 */
	countImportedBlobs(): number {
		const rows = this.sql
			.exec("SELECT COUNT(*) as count FROM imported_blobs")
			.toArray();
		return rows.length > 0 ? ((rows[0]!.count as number) ?? 0) : 0;
	}

	/**
	 * List one reference per CID, even if an upload was previously tracked.
	 * The Worker checks the public object outside the Durable Object.
	 */
	listReferencedBlobs(
		limit: number,
		cursor?: string,
	): { blobs: Array<{ cid: string; recordUri: string }>; cursor?: string } {
		const blobs: Array<{ cid: string; recordUri: string }> = [];
		const rows = this.sql
			.exec(
				"SELECT blobCid,MIN(recordUri) AS recordUri FROM record_blob WHERE blobCid > ? GROUP BY blobCid ORDER BY blobCid LIMIT ?",
				cursor ?? "",
				limit + 1,
			)
			.toArray();
		for (const row of rows.slice(0, limit)) {
			blobs.push({
				cid: row.blobCid as string,
				recordUri: row.recordUri as string,
			});
		}

		const hasMore = rows.length > limit;
		const nextCursor = hasMore ? blobs[blobs.length - 1]?.cid : undefined;

		return { blobs, cursor: nextCursor };
	}

	/**
	 * Clear all blob tracking data (for testing).
	 */
	clearBlobTracking(): void {
		this.sql.exec("DELETE FROM record_blob");
		this.sql.exec("DELETE FROM imported_blobs");
	}
}
