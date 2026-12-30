import { isDid, isHandle } from "@atcute/lexicons/syntax";
import { validMaxGrantSeconds } from "@coywolf/den-oauth-provider";
import { getSigningKeypair } from "./service-auth";
import type { PDSEnv } from "./types";
import type { AccountDurableObject } from "./account-do";
import { resolveMedia, type MemberMedia } from "./member-media-storage";

export interface MemberEnv extends PDSEnv {
	MEDIA?: MemberMedia;
	/** Trusted host approval for this request's derivative and draft. */
	MEDIA_APPROVAL?: { cid: string; intent: string };
	/** Optional trusted upload intent per CID for this publication. */
	MEDIA_INTENTS?: Record<string, string>;
	MEMBER: {
		id: string;
		active: boolean;
		handleRevision: number;
		keyGeneration: number;
	};
}

type Placement = Pick<PDSEnv, "ACCOUNT" | "DATA_LOCATION">;
type Account = DurableObjectStub<AccountDurableObject>;
const selected = Symbol("confirmed account");
const confirmation = Symbol("member confirmation");
type Bound = MemberEnv & { [selected]: Account; [confirmation]: Uint8Array };

export function memberProof(env: PDSEnv) {
	return (env as Bound)[confirmation];
}

export function mediaStore(env: PDSEnv) {
	return getAccountDO(env).media(memberProof(env));
}

export function hasMemberMedia(
	env: PDSEnv,
): env is MemberEnv & { MEDIA: MemberMedia } {
	return "MEMBER" in env && (env as MemberEnv).MEDIA !== undefined;
}

export function snapshotMember(input: MemberEnv): MemberEnv {
	const env = { ...input, MEMBER: { ...input.MEMBER } };
	if (env.MEDIA !== undefined) {
		const config = resolveMedia(env.MEDIA, memberObjectId(env, env.MEMBER.id));
		if (config.origin === "https://" + env.PDS_HOSTNAME)
			throw new Error("Media requires a separate origin");
		if (env.MEDIA_INTENTS) env.MEDIA_INTENTS = { ...env.MEDIA_INTENTS };
		env.MEDIA = {
			origin: config.origin,
			storage: env.MEDIA.storage,
			policy: config.policy,
			clientId: config.clientId,
			limits: config.limits,
		};
		if (env.MEDIA_APPROVAL) env.MEDIA_APPROVAL = { ...env.MEDIA_APPROVAL };
	}
	if (env.RELAY) env.RELAY = { ...env.RELAY };
	return env;
}

function namespace(env: Placement) {
	return env.DATA_LOCATION === "eu"
		? env.ACCOUNT.jurisdiction("eu")
		: env.ACCOUNT;
}

function stub(env: Placement, name: string) {
	const ns = namespace(env);
	const id = ns.idFromName(name);
	const hint = env.DATA_LOCATION;
	return hint && hint !== "auto" && hint !== "eu"
		? ns.get(id, { locationHint: hint })
		: ns.get(id);
}

function memberName(id: string) {
	if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id))
		throw new Error("Invalid member ID");
	return "member:" + id;
}

// Resolve only from trusted configuration. The HTTP request never supplies an ID.
export function memberObjectId(env: Placement, id: string) {
	return namespace(env).idFromName(memberName(id));
}

export function getAccountDO(env: PDSEnv): Account {
	if (!("MEMBER" in env)) return stub(env, "account");
	const account = (env as Bound)[selected];
	if (!account) throw new Error("Unconfirmed member");
	return account;
}

export function confirmed(env: PDSEnv) {
	if (!validMaxGrantSeconds(env.OAUTH_MAX_GRANT_SECONDS)) return false;
	return !("MEMBER" in env) || Boolean((env as Bound)[selected]);
}

export type MemberIdentity = Pick<
	MemberEnv,
	| "MEMBER"
	| "DID"
	| "HANDLE"
	| "PDS_HOSTNAME"
	| "SIGNING_KEY"
	| "SIGNING_KEY_PUBLIC"
>;

export function memberIdentity(env: MemberIdentity) {
	const { id, active, handleRevision, keyGeneration } = env.MEMBER;
	memberName(id);
	if (
		active !== true ||
		!Number.isSafeInteger(handleRevision) ||
		handleRevision < 1 ||
		!Number.isSafeInteger(keyGeneration) ||
		keyGeneration < 1 ||
		!isDid(env.DID) ||
		!isHandle(env.HANDLE) ||
		!isHandle(env.PDS_HOSTNAME) ||
		env.PDS_HOSTNAME !== env.PDS_HOSTNAME.toLowerCase() ||
		[env.SIGNING_KEY, env.SIGNING_KEY_PUBLIC].some(
			(v) => typeof v !== "string" || !v,
		)
	) {
		throw new Error("Invalid member configuration");
	}
	return {
		id,
		did: env.DID,
		host: env.PDS_HOSTNAME,
		handle: env.HANDLE,
		handleRevision,
		keyGeneration,
		publicKey: env.SIGNING_KEY_PUBLIC,
	};
}

function owner(env: MemberEnv) {
	if (
		!validMaxGrantSeconds(env.OAUTH_MAX_GRANT_SECONDS) ||
		[env.AUTH_TOKEN, env.JWT_SECRET, env.PASSWORD_HASH].some(
			(v) => typeof v !== "string" || !v,
		) ||
		env.SPACES ||
		env.SPACES_INDEX ||
		env.SPACES_ENABLED === "true" ||
		env.BLOBS
	)
		throw new Error("Invalid member configuration");
	const identity = memberIdentity(env);
	const placement =
		env.MEDIA === undefined
			? undefined
			: resolveMedia(env.MEDIA, memberObjectId(env, identity.id)).placement;
	return { ...identity, placement };
}

type Owner = ReturnType<typeof owner>;
const ownerKey = "den:member:v1";

export function assertStandalone(ctx: DurableObjectState) {
	if (ctx.storage.kv.get(ownerKey) !== undefined)
		throw new Error("Missing member configuration");
}

// Only the two allowances may change between requests to a running object.
export function mediaProof(media: MemberMedia, id: DurableObjectId) {
	const config = resolveMedia(media, id);
	const { maxBytes, maxObjects, ...limits } = config.limits;
	return { ...config, limits };
}

// The Worker and object resolve their own copies of the active directory row.
// Compare the complete signing and authentication configuration on private RPC.
// Only the public owner record is durable.
async function proof(env: MemberEnv, record: Owner) {
	const bytes = new TextEncoder().encode(
		JSON.stringify([
			record,
			env.SIGNING_KEY,
			env.JWT_SECRET,
			env.AUTH_TOKEN,
			env.PASSWORD_HASH,
			env.EMAIL ?? null,
			...(env.OAUTH_MAX_GRANT_SECONDS === undefined
				? []
				: [env.OAUTH_MAX_GRANT_SECONDS]),
			...(env.MEDIA
				? [mediaProof(env.MEDIA, memberObjectId(env, record.id))]
				: []),
		]),
	);
	return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

// Called inside the object's startup barrier, before exposing any store or stream.
export async function initializeMember(
	ctx: DurableObjectState,
	env: MemberEnv,
) {
	const next = owner(env);
	if (!ctx.id.equals(memberObjectId(env, next.id)))
		throw new Error("Wrong account object");
	await getSigningKeypair(env);
	const prior = ctx.storage.kv.get<Owner>(ownerKey);
	if (prior === undefined) {
		const tables = ctx.storage.sql.exec(
			"SELECT 1 FROM sqlite_schema WHERE type='table' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*' LIMIT 1",
		);
		if (
			tables.toArray().length ||
			Array.from(ctx.storage.kv.list({ limit: 1 })).length
		)
			throw new Error("Unowned data");
	} else if (
		!prior ||
		prior.id !== next.id ||
		prior.did !== next.did ||
		prior.host !== next.host ||
		prior.keyGeneration !== next.keyGeneration ||
		prior.publicKey !== next.publicKey ||
		(prior.placement !== undefined &&
			(prior.placement.owner !== next.placement?.owner ||
				prior.placement.namespace !== next.placement?.namespace)) ||
		!Number.isSafeInteger(prior.handleRevision) ||
		prior.handleRevision > next.handleRevision ||
		(prior.handleRevision === next.handleRevision &&
			prior.handle !== next.handle)
	) {
		throw new Error("Account owner conflict");
	}
	// An older build could have rewritten the owner on a handle change
	// without preserving the placement. The media ledger must still agree.
	if (
		prior &&
		!prior.placement &&
		ctx.storage.sql
			.exec(
				"SELECT 1 FROM sqlite_schema WHERE type='table' AND name='member_media'",
			)
			.toArray().length &&
		(!next.placement ||
			ctx.storage.sql
				.exec("SELECT placement FROM member_media WHERE id=1")
				.one().placement !== next.placement.namespace)
	)
		throw new Error("Account owner conflict");
	if (
		!prior ||
		prior.handleRevision !== next.handleRevision ||
		(!prior.placement && next.placement)
	)
		ctx.storage.kv.put(ownerKey, next);
	return proof(env, next);
}

export async function bindMember(input: MemberEnv): Promise<Bound> {
	// Snapshot the caller's selection before yielding to any other request.
	const env = snapshotMember(input);
	const record = owner(env);
	const account = stub(env, memberName(record.id));
	const digest = await proof(env, record);
	if (!(await account.confirmMember(digest)))
		throw new Error("Member unavailable");
	return { ...env, [selected]: account, [confirmation]: digest };
}
