import { DurableObject } from "cloudflare:workers";
import { timingSafeEqual } from "node:crypto";
import { validMaxGrantSeconds } from "@coywolf/den-oauth-provider";
import {
	assertStandalone,
	hasMemberMedia,
	initializeMember,
	snapshotMember,
	type MemberEnv,
} from "./account-routing";
import {
	initializeMedia,
	MemberMediaStore,
	nextMediaAlarm,
} from "./member-media-store";
import { bounded, collectMediaBatch } from "./member-media";
import { resolveMedia } from "./member-media-storage";
import type { Repo } from "@atproto/repo";
import { SqliteRepoStorage } from "./repo/storage";
import { SqliteOAuthStorage } from "./oauth-storage";
import { Sequencer } from "./repo/sequencer";
import { AccountStore } from "./account/store";
import { Firehose } from "./repo/firehose";
import { RelaySchedule } from "./relay-schedule";
import { RepoEngine } from "./repo/engine";
import { checkOwner } from "./repo/member-import";
import { RepoFacet } from "./repo/facet";
import { getRepoCar } from "./repo/sync";
import type { PDSEnv } from "./types";

const cleanupInterval = 86_400_000;

/**
 * Account Durable Object - manages a single user's AT Protocol repository.
 *
 * This DO provides:
 * - SQLite-backed block storage for the repository
 * - AT Protocol Repo instance for repository operations
 * - Firehose WebSocket connections
 * - Sequence number management
 *
 * The Worker talks to it through three RpcTarget facets — repo(),
 * account() and authStore() — plus the fetch handler for WebSocket
 * upgrades and streaming responses.
 */
export class AccountDurableObject extends DurableObject<PDSEnv> {
	private storage: SqliteRepoStorage | null = null;
	private accountStore: AccountStore | null = null;
	private oauthStorage: SqliteOAuthStorage | null = null;
	private sequencer: Sequencer | null = null;
	private firehose: Firehose | null = null;
	private engine: RepoEngine | null = null;
	private repoFacet: RepoFacet | null = null;
	private storageInitialized = false;
	#memberProof: Uint8Array | undefined;
	#cleanupAt = 0;
	#scheduleMedia?: () => Promise<void>;

	constructor(ctx: DurableObjectState, env: PDSEnv) {
		if ("MEMBER" in env) env = snapshotMember(env as MemberEnv);
		super(ctx, env);

		// Validate required environment variables at startup
		if (!validMaxGrantSeconds(env.OAUTH_MAX_GRANT_SECONDS))
			throw new Error("Invalid OAUTH_MAX_GRANT_SECONDS");
		if (!env.SIGNING_KEY) {
			throw new Error("Missing required environment variable: SIGNING_KEY");
		}
		if (!env.DID) {
			throw new Error("Missing required environment variable: DID");
		}
		if ("MEMBER" in env) {
			ctx.blockConcurrencyWhile(async () => {
				this.#memberProof = await initializeMember(ctx, env as MemberEnv);
			});
		} else {
			assertStandalone(ctx);
		}
	}

	/** Private RPC. Never return the proof or the persisted owner record. */
	confirmMember(proof: Uint8Array): boolean {
		const current = this.#memberProof;
		return (
			!!current &&
			current.length === proof.length &&
			timingSafeEqual(current, proof)
		);
	}

	/**
	 * Initialize the storage adapter. Called lazily on first storage access.
	 */
	private async ensureStorageInitialized(): Promise<void> {
		if (!this.storageInitialized) {
			await this.ctx.blockConcurrencyWhile(async () => {
				if (this.storageInitialized) return; // Double-check after acquiring lock

				// Determine initial active state from env var (default true for new accounts)
				const initialActive =
					this.env.INITIAL_ACTIVE === undefined ||
					this.env.INITIAL_ACTIVE === "true" ||
					this.env.INITIAL_ACTIVE === "1";

				const media = hasMemberMedia(this.env) ? this.env.MEDIA : undefined;
				const storage = this.ctx.storage;
				if (media?.limits.maxDraftSeconds !== undefined) {
					this.#scheduleMedia = async () => {
						const current = await storage.getAlarm();
						const next = nextMediaAlarm(storage.sql, this.#cleanupAt);
						// Renewals and publication can move the first deadline later.
						// Never postpone a batch that's already about to run.
						if (
							current === next ||
							(current !== null && current < next && next <= Date.now() + 1000)
						)
							return;
						await storage.setAlarm(next);
					};
				}
				this.storage = new SqliteRepoStorage(this.ctx.storage, !!media);
				this.storage.initSchema(initialActive);
				if (media)
					initializeMedia(
						this.ctx.storage,
						resolveMedia(media, this.ctx.id).placement.namespace,
					);
				this.accountStore = new AccountStore(this.ctx.storage.sql);
				this.accountStore.initSchema();
				this.oauthStorage = new SqliteOAuthStorage(this.ctx.storage);
				this.oauthStorage.initSchema();
				this.sequencer = new Sequencer(this.ctx.storage.sql);
				this.firehose = new Firehose(this.sequencer, () =>
					this.ctx.getWebSockets(),
				);
				this.engine = new RepoEngine({
					storage: this.storage,
					sequencer: this.sequencer,
					did: this.env.DID,
					signingKey: this.env.SIGNING_KEY,
					lock: (fn) => this.ctx.blockConcurrencyWhile(fn),
					broadcast: (event) => this.firehose!.broadcast(event),
				});
				this.repoFacet = new RepoFacet(
					this.engine,
					this.storage,
					this.#memberProof
						? () => this.firehose!.closeSubscribers()
						: undefined,
					media
						? (proof) => {
								if (!this.confirmMember(proof))
									throw new Error("MediaUnavailable");
								return new MemberMediaStore(
									this.ctx.storage,
									this.env.DID,
									media,
								);
							}
						: undefined,
					media
						? (proof, expected) => {
								if (!this.confirmMember(proof))
									throw new Error("MediaUnavailable");
								checkOwner(this.env as MemberEnv, expected);
								return media.limits;
							}
						: undefined,
					this.#scheduleMedia,
				);
				this.storageInitialized = true;

				// Run cleanup on initialization
				this.runCleanup();

				if (this.#scheduleMedia) await this.#scheduleMedia();
				else if ((await storage.getAlarm()) === null)
					await storage.setAlarm(this.#cleanupAt);
			});
		}
	}

	/**
	 * Run cleanup on storage to remove expired entries
	 */
	private runCleanup(): void {
		if (this.accountStore) {
			this.accountStore.cleanupPasskeyTokens();
		}
		if (this.oauthStorage) {
			this.oauthStorage.cleanup();
		}
		this.#cleanupAt = Date.now() + cleanupInterval;
	}

	/**
	 * Alarm handler for periodic cleanup
	 * Called by Cloudflare Workers when the alarm fires
	 */
	override async alarm(): Promise<void> {
		await this.ensureStorageInitialized();

		// Run cleanup
		this.runCleanup();

		const storage = this.ctx.storage;
		const media = hasMemberMedia(this.env) ? this.env.MEDIA : undefined;
		if (media?.limits.maxDraftSeconds === undefined) {
			await storage.setAlarm(this.#cleanupAt);
			return;
		}

		const store = new MemberMediaStore(storage, this.env.DID, media);
		let failed = true;
		try {
			const result = await bounded((signal) =>
				collectMediaBatch(store, media.storage, signal),
			);
			failed = result.failed > 0;
		} finally {
			// One batch per alarm. Re-read after bucket I/O, including stages
			// created during the wait. Back off on unconfirmed deletes.
			await storage.setAlarm(
				nextMediaAlarm(storage.sql, this.#cleanupAt, failed),
			);
		}
	}

	/**
	 * Get the storage adapter for direct access (used by tests and internal operations).
	 */
	async getStorage(): Promise<SqliteRepoStorage> {
		await this.ensureStorageInitialized();
		return this.storage!;
	}

	/**
	 * Get the repo engine for repository operations.
	 */
	private async getEngine(): Promise<RepoEngine> {
		await this.ensureStorageInitialized();
		return this.engine!;
	}

	/**
	 * RPC facet: repository operations (records, sync, migration, blobs).
	 */
	async repo(): Promise<RepoFacet> {
		await this.ensureStorageInitialized();
		return this.repoFacet!;
	}

	async media(proof: Uint8Array): Promise<MemberMediaStore> {
		if (!hasMemberMedia(this.env) || !this.confirmMember(proof))
			throw new Error("Unconfirmed media placement");
		await this.ensureStorageInitialized();
		return new MemberMediaStore(
			this.ctx.storage,
			this.env.DID,
			this.env.MEDIA,
			this.#scheduleMedia,
		);
	}

	/**
	 * RPC facet: person-account data (passkeys, app passwords, preferences, email).
	 */
	async account(): Promise<AccountStore> {
		await this.ensureStorageInitialized();
		return this.accountStore!;
	}

	/**
	 * RPC facet: OAuth storage (codes, tokens, clients, PAR, nonces,
	 * permission sets, WebAuthn challenges).
	 */
	async authStore(): Promise<SqliteOAuthStorage> {
		await this.ensureStorageInitialized();
		return this.oauthStorage!;
	}

	/**
	 * Get the Repo instance for repository operations.
	 */
	async getRepo(): Promise<Repo> {
		const engine = await this.getEngine();
		return engine.getRepo();
	}

	/**
	 * RPC method: Health check - verifies storage is accessible
	 */
	async healthCheck(): Promise<{ ok: true }> {
		this.ctx.storage.sql.exec("SELECT 1").toArray();
		return { ok: true };
	}

	/** Private RPC. Only link an unspent approval in its owning account. */
	async registerGrant(
		did: string,
		host: string,
		pending: {
			code: string;
			clientId: string;
			redirectUri: string;
			challenge: string;
			dpopJkt: string;
			grantId: string;
		},
	): Promise<boolean> {
		if (
			!this.#memberProof ||
			did !== this.env.DID ||
			host !== this.env.PDS_HOSTNAME
		)
			return false;
		await this.ensureStorageInitialized();
		if (!this.storage!.activeState()) return false;
		return (
			this.ctx.storage.sql
				.exec(
					`UPDATE oauth_auth_codes SET grant_id=?, expected_jkt=?
			WHERE code=? AND sub=? AND client_id=? AND redirect_uri=? AND code_challenge=?
			AND code_challenge_method='S256' AND expires_at>? AND claimed=0 AND grant_id IS NULL
			RETURNING 1`,
					pending.grantId,
					pending.dpopJkt,
					pending.code,
					did,
					pending.clientId,
					pending.redirectUri,
					pending.challenge,
					Date.now(),
				)
				.toArray().length === 1
		);
	}

	/** Private RPC. Erase the current authority, including a reserved code. */
	async retireGrant(
		did: string,
		host: string,
		clientId: string,
		grantId: string,
	): Promise<"pending" | "tokens" | "absent"> {
		if (
			!this.#memberProof ||
			did !== this.env.DID ||
			host !== this.env.PDS_HOSTNAME
		)
			return "absent";
		await this.ensureStorageInitialized();
		const { storage } = this.ctx;
		return storage.transactionSync(() => {
			const args = [grantId, did, clientId];
			if (
				storage.sql
					.exec(
						"DELETE FROM oauth_auth_codes WHERE grant_id=? AND sub=? AND client_id=? RETURNING 1",
						...args,
					)
					.toArray().length
			)
				return "pending";
			if (
				storage.sql
					.exec(
						"DELETE FROM oauth_tokens WHERE grant_id=? AND sub=? AND client_id=? RETURNING 1",
						...args,
					)
					.toArray().length
			)
				return "tokens";
			return "absent";
		});
	}

	/** Internal RPC, called only by the Worker with its configured relay origins. */
	async claimRelayCrawls(
		did: string,
		host: string,
		origins: string[],
		retry: boolean,
	) {
		if (did !== this.env.DID || host !== this.env.PDS_HOSTNAME) {
			return [];
		}
		const storage = await this.getStorage();
		if (!(await storage.getActive())) return [];
		const schedule = new RelaySchedule(this.ctx.storage.kv);
		const now = Date.now();
		// A socket can suppress a passive poke. It cannot disprove an
		// independent report that a particular relay missed an event.
		if (!retry && (!schedule.check(now) || this.ctx.getWebSockets().length))
			return [];
		return origins.map((origin) => ({
			origin,
			claim: schedule.claim(origin, retry, now),
		}));
	}

	async completeRelayCrawl(origin: string, id: string, retryAfter: number) {
		return new RelaySchedule(this.ctx.storage.kv).complete(
			origin,
			id,
			retryAfter,
			Date.now(),
		);
	}

	/**
	 * RPC method: Firehose status - returns subscriber count and latest sequence
	 */
	async getFirehoseStatus(): Promise<{
		subscribers: Array<{
			connectedAt: number;
			cursor: number;
			ip: string | null;
		}>;
		latestSeq: number | null;
	}> {
		const sockets = this.ctx.getWebSockets();
		await this.ensureStorageInitialized();
		const seq = this.sequencer!.getLatestSeq();
		return {
			subscribers: sockets.map((ws) => {
				const attachment = ws.deserializeAttachment() as {
					cursor: number;
					connectedAt: number;
					ip: string | null;
				};
				return {
					connectedAt: attachment.connectedAt,
					cursor: attachment.cursor,
					ip: attachment.ip ?? null,
				};
			}),
			latestSeq: seq || null,
		};
	}

	/**
	 * Handle streaming getRepo via fetch (not RPC, to enable streaming response).
	 */
	private async handleGetRepo(): Promise<Response> {
		const storage = await this.getStorage();
		return getRepoCar(this.ctx.storage.sql, storage);
	}

	/**
	 * Handle WebSocket upgrade for firehose (subscribeRepos).
	 */
	async handleFirehoseUpgrade(request: Request): Promise<Response> {
		await this.ensureStorageInitialized();

		const url = new URL(request.url);
		const cursorParam = url.searchParams.get("cursor");
		const cursor = cursorParam ? parseInt(cursorParam, 10) : null;

		// A directory lookup can predate deactivation. Keep this local read
		// and acceptWebSocket in one turn. Standalone migrations keep streaming.
		if (this.#memberProof && !this.storage!.activeState()) {
			return Response.json(
				{
					error: "RepoDeactivated",
					message: "Repository has been deactivated",
				},
				{ status: 400, headers: { "Cache-Control": "no-store" } },
			);
		}

		// Create WebSocket pair
		const pair = new WebSocketPair();
		const client = pair[0];
		const server = pair[1];

		// Accept with hibernation
		this.ctx.acceptWebSocket(server);

		// Store cursor and client metadata in attachment
		server.serializeAttachment({
			cursor: cursor ?? 0,
			connectedAt: Date.now(),
			ip: request.headers.get("CF-Connecting-IP") ?? null,
		});

		// Backfill if cursor provided
		if (cursor !== null) {
			await this.firehose!.backfill(server, cursor);
		}

		return new Response(null, {
			status: 101,
			webSocket: client,
		});
	}

	/**
	 * WebSocket message handler (hibernation API).
	 */
	override webSocketMessage(
		_ws: WebSocket,
		_message: string | ArrayBuffer,
	): void {
		// Firehose is server-push only, ignore client messages
	}

	/**
	 * WebSocket close handler (hibernation API).
	 */
	override webSocketClose(
		ws: WebSocket,
		code: number,
		_reason: string,
		_wasClean: boolean,
	): void {
		// Complete the peer's close handshake even with the hibernation API.
		// Do not echo peer-controlled reasons or reserved status codes.
		if (ws.readyState !== WebSocket.CLOSED)
			ws.close(code === 1000 ? 1000 : 1001);
	}

	/**
	 * WebSocket error handler (hibernation API).
	 */
	override webSocketError(_ws: WebSocket, error: Error): void {
		console.error("WebSocket error:", error);
	}

	/**
	 * HTTP fetch handler for WebSocket upgrades and streaming responses.
	 * Used instead of RPC when the response can't be serialized (WebSocket)
	 * or when streaming is needed to avoid buffering large payloads (getRepo).
	 */
	override async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/xrpc/com.atproto.sync.subscribeRepos") {
			return this.handleFirehoseUpgrade(request);
		}
		if (url.pathname === "/xrpc/com.atproto.sync.getRepo") {
			return this.handleGetRepo();
		}

		// All other requests should use RPC methods, not fetch
		return new Response("Method not allowed", { status: 405 });
	}
}
