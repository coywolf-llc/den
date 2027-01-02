import type { MemberRecovery, MemberSnapshot } from "./member-import";
import { RecoveryStore, retireWriter } from "../member-recovery-store";
import type { MemberMedia } from "../member-media-storage";
import {
	mediaHead,
	type MediaGrant,
	type MemberMediaStore,
} from "../member-media-store";
import type { Publication, VerifyPictures } from "./member-write";
import { RpcTarget } from "cloudflare:workers";
import type { PutConditions, RepoEngine } from "./engine";
import type { SqliteRepoStorage } from "./storage";
import { getBlocksCar, getRecordProofCar } from "./sync";
import type { ValidationStatus } from "../validation";

/**
 * The repo host's remote surface: the subset of engine and storage
 * operations that is safe to call over Workers RPC. The Durable Object
 * hands this to the Worker as a stub (via repo()); methods returning
 * non-serializable objects (Repo, Keypair) stay off it by design.
 */
export class RepoFacet extends RpcTarget {
	constructor(
		private engine: RepoEngine,
		private storage: SqliteRepoStorage,
		private closeSubscriptions?: () => void,
		private memberLedger?: (proof: Uint8Array) => MemberMediaStore,
		private recoveryLimits?: (
			proof: Uint8Array,
			expected: MemberSnapshot,
		) => MemberMedia["limits"],
		private scheduleMedia?: () => Promise<void>,
	) {
		super();
	}

	// One facet per account. Serialize changes to the head across awaits, including
	// competing create/delete/batch writes. Reads and firehose events stay unblocked.
	private pending: Promise<void> = Promise.resolve();

	private async write<T>(work: () => Promise<T>): Promise<T> {
		const previous = this.pending;
		let release!: () => void;
		this.pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		await previous;
		try {
			return await work();
		} finally {
			release();
		}
	}

	publish(
		proof: Uint8Array,
		grant: MediaGrant,
		request: Publication,
		verify: VerifyPictures,
	) {
		if (!this.memberLedger) throw new Error("MediaClosed");
		const ledger = this.memberLedger(proof);
		return this.write(async () => {
			const result = await this.engine.publish(ledger, grant, request, verify);
			// The commit may have consumed the stage with the earliest expiry.
			if (this.scheduleMedia) await this.scheduleMedia();
			return result;
		});
	}

	describeRepo(): Promise<{
		did: string;
		collections: string[];
		cid: string;
	}> {
		return this.engine.describeRepo();
	}

	getRecord(
		collection: string,
		rkey: string,
	): Promise<{
		cid: string;
		record: Rpc.Serializable<any>;
	} | null> {
		return this.engine.getRecord(collection, rkey) as Promise<{
			cid: string;
			record: Rpc.Serializable<any>;
		} | null>;
	}

	listRecords(
		collection: string,
		opts: {
			limit: number;
			cursor?: string;
			reverse?: boolean;
		},
	): Promise<{
		records: Array<{ uri: string; cid: string; value: unknown }>;
		cursor?: string;
	}> {
		return this.engine.listRecords(collection, opts);
	}

	createRecord(
		collection: string,
		rkey: string | undefined,
		record: unknown,
		validationStatus?: ValidationStatus,
		swapCommit?: string,
		promote?: () => Promise<void>,
	): Promise<{
		uri: string;
		cid: string;
		commit: { cid: string; rev: string };
		validationStatus?: ValidationStatus;
	}> {
		return this.write(() =>
			this.engine.createRecord(
				collection,
				rkey,
				record,
				validationStatus,
				swapCommit,
				promote,
			),
		);
	}

	deleteRecord(
		collection: string,
		rkey: string,
		conditions?: PutConditions,
	): Promise<{ commit: { cid: string; rev: string } } | null> {
		return this.write(() =>
			this.engine.deleteRecord(collection, rkey, conditions),
		);
	}

	putRecord(
		collection: string,
		rkey: string,
		record: unknown,
		validationStatus?: ValidationStatus,
		conditions?: PutConditions,
		promote?: () => Promise<void>,
	): Promise<{
		uri: string;
		cid: string;
		commit: { cid: string; rev: string };
		validationStatus?: ValidationStatus;
	}> {
		return this.write(() =>
			this.engine.putRecord(
				collection,
				rkey,
				record,
				validationStatus,
				conditions,
				promote,
			),
		);
	}

	applyWrites(
		writes: Array<{
			$type: string;
			collection: string;
			rkey?: string;
			value?: unknown;
			validationStatus?: ValidationStatus;
		}>,
		swapCommit?: string,
		promote?: () => Promise<void>,
	): Promise<{
		commit: { cid: string; rev: string };
		results: Array<{
			$type: string;
			uri?: string;
			cid?: string;
			validationStatus?: ValidationStatus;
		}>;
	}> {
		return this.write(() =>
			this.engine.applyWrites(writes, swapCommit, promote),
		);
	}

	getStatus(): Promise<{
		did: string;
		head: string;
		rev: string;
	}> {
		return this.engine.getStatus();
	}

	getActive(): Promise<boolean> {
		return this.storage.getActive();
	}

	countRecords(): Promise<number> {
		return this.engine.countRecords();
	}

	activateAccount(): Promise<void> {
		return this.write(async () => {
			await this.engine.activateAccount();
			// An alarm during a pause left the account on daily cleanup.
			if (this.scheduleMedia) await this.scheduleMedia();
		});
	}

	deactivateAccount(): Promise<void> {
		return this.write(async () => {
			try {
				await this.engine.deactivateAccount();
			} finally {
				// Finish before a queued reactivation. Also handle a repeated
				// deactivation or an interrupted status announcement.
				if (this.closeSubscriptions && !this.storage.activeState()) {
					this.closeSubscriptions();
				}
			}
		});
	}

	emitIdentityEvent(handle?: string): Promise<{ seq: number }> {
		return this.engine.emitIdentityEvent(handle);
	}

	importMember(proof: Uint8Array, expected: MemberSnapshot, car: Uint8Array) {
		if (!this.recoveryLimits) throw new Error("MediaClosed");
		const limits = this.recoveryLimits(proof, expected);
		return this.write(() => this.engine.importMember(expected, car, limits));
	}

	recovery(proof: Uint8Array, ticket: MemberRecovery) {
		if (!this.recoveryLimits) throw new Error("MediaClosed");
		this.recoveryLimits(proof, ticket);
		return new RecoveryStore(this.storage.durable, ticket);
	}

	retireWriter(proof: Uint8Array, expected: MemberSnapshot) {
		if (!this.recoveryLimits) throw new Error("MediaClosed");
		this.recoveryLimits(proof, expected);
		return this.write(async () => retireWriter(this.storage.durable, expected));
	}

	importRepo(carBytes: Uint8Array): Promise<{
		did: string;
		rev: string;
		cid: string;
	}> {
		return this.write(() => this.engine.importRepo(carBytes));
	}

	resetMigration(): Promise<{
		blocksDeleted: number;
		blobsCleared: number;
	}> {
		return this.write(() => this.engine.resetMigration());
	}

	/**
	 * Get specific blocks by CID as a CAR file.
	 */
	getBlocks(cids: string[]): Promise<Uint8Array> {
		return getBlocksCar(this.storage, cids);
	}

	/**
	 * Get a record with proof as a CAR file.
	 */
	getRecordProof(collection: string, rkey: string): Promise<Uint8Array> {
		return getRecordProofCar(this.storage, collection, rkey);
	}

	countBlocks(): Promise<number> {
		return this.storage.countBlocks();
	}

	async countExpectedBlobs(): Promise<number> {
		await this.completeBlobIndex();
		return this.storage.countExpectedBlobs();
	}

	countImportedBlobs(): number {
		if (!this.storage.managedMedia) return this.storage.countImportedBlobs();
		// Native publication consumes the receipt and clears verification
		// columns. Inactive imports count only evidence from the current run.
		const sql = this.storage.durable.sql;
		const live = mediaHead(sql);
		const filter = live
			? "b.visible=1"
			: `b.verified=f.incarnation AND EXISTS (
				SELECT 1 FROM member_recovery c JOIN member_media m USING(id)
				JOIN repo_state r USING(id) WHERE c.generation=m.generation
				AND c.head=r.root_cid AND c.rev=r.rev AND m.retired=0)`;
		return sql
			.exec<{ n: number }>(
				`SELECT count(DISTINCT b.blobCid) AS n
			FROM record_blob b JOIN member_file f ON b.blobCid=f.cid
			WHERE f.state='ready' AND b.issue IS NULL AND b.declaredSize=f.size
			AND b.declaredMime=f.mime AND ${filter}`,
			)
			.one().n;
	}

	async listReferencedBlobs(
		limit: number,
		cursor?: string,
	): Promise<{
		blobs: Array<{ cid: string; recordUri: string }>;
		cursor?: string;
	}> {
		await this.completeBlobIndex();
		if (this.storage.managedMedia) throw new Error("PrivateRecoveryRequired");
		return this.storage.listReferencedBlobs(limit, cursor);
	}

	// A repository imported by an earlier version has no legacy image
	// references in its index. Add them before the index is counted or listed,
	// in turn with imports and other changes to the head. Uploads do not wait
	// for this: an upload that stays staged is still reported as missing.
	private async completeBlobIndex(): Promise<void> {
		if (this.storage.managedMedia) return;
		if (this.storage.hasCurrentBlobIndex()) return;
		await this.write(() => this.engine.ensureBlobIndex());
	}

	/**
	 * Record an already-stored blob's metadata.
	 *
	 * The blob bytes are written to R2 by the stateless Worker, not here.
	 * This DO is single-threaded and also holds the relay's firehose
	 * WebSocket; awaiting an R2 put inside it (R2 latency is independent of
	 * object size — even a small image can stall) pins the input gate, and
	 * Cloudflare resets the object when a storage op can't complete in time,
	 * dropping the firehose and desyncing the relay. Only the tiny tracking
	 * row needs the DO's SQLite.
	 */
	trackBlob(
		cid: string,
		size: number,
		mimeType: string,
	): { referenced: boolean } {
		this.storage.trackImportedBlob(cid, size, mimeType);
		// Report whether an existing record already references this CID so
		// the Worker can promote the staged upload immediately (migration
		// uploads arrive after their referencing records were imported, so
		// no later record write will do it).
		return { referenced: this.storage.isBlobReferenced(cid) };
	}
}
