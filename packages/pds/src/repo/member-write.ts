import { isNsid, isRecordKey } from "@atcute/lexicons/syntax";
import { now } from "@atcute/tid";
import { CID } from "@atproto/lex-data";
import { jsonToLex } from "@atproto/lex-json";
import {
	MemoryBlockstore,
	Repo,
	WriteOpAction,
	cidForRecord,
	type RecordWriteOp,
} from "@atproto/repo";
import type { Secp256k1Keypair } from "@atproto/crypto";
import { permissionsFor } from "@coywolf/den-oauth-provider";
import { beginPublication, type Replacement } from "../member-publication";
import { recordPictures, type Picture } from "../member-references";
import type { MediaGrant, MemberMediaStore } from "../member-media-store";
import type { MediaFile } from "../member-media-storage";
import type { ValidationStatus } from "../validation";
import type { SqliteRepoStorage } from "./storage";
import type { CommitData, Sequencer } from "./sequencer";
import { listCollectionLeaves } from "./list-records";

export type MemberWrite = {
	$type: string;
	collection: string;
	rkey?: string;
	value?: unknown;
	validationStatus?: ValidationStatus;
};
export type Publication = {
	writes: MemberWrite[];
	swapCommit?: string;
	swapRecord?: string | null;
	intents?: Record<string, string>;
};
export type VerifyPictures = (files: MediaFile[]) => Promise<void>;
type Result = {
	$type: string;
	uri?: string;
	cid?: string;
	validationStatus?: ValidationStatus;
};
type Change = { original: CID | null; current: CID | null; op: RecordWriteOp };

const prefix = "com.atproto.repo.applyWrites#";

// Runs on the same queue as import, reset and deactivation. Only the Worker
// receives the immutable locators to verify, never the signing key or SQL.
export async function writeMemberRecords(
	storage: SqliteRepoStorage,
	sequencer: Sequencer,
	did: string,
	keypair: Secp256k1Keypair,
	ledger: MemberMediaStore,
	grant: MediaGrant,
	input: Publication,
	verify: VerifyPictures,
) {
	const { writes, swapCommit, swapRecord, intents } = input;
	if (!writes.length || writes.length > 200) throw new Error("InvalidRequest");
	const { sql } = storage.durable;
	const publication = beginPublication(sql, ledger, grant);
	if (swapCommit !== undefined && swapCommit !== publication.head)
		throw new Error("InvalidSwap");
	// A failed first write must not leave even an initial root behind.
	const repo = publication.head
		? await Repo.load(storage, CID.parse(publication.head))
		: null;
	const permissions = permissionsFor(grant.scope);

	const changes = new Map<string, Change>();
	const replacements = new Map<string, Replacement>();
	const results: Result[] = [];
	for (const write of writes) {
		const { collection, validationStatus } = write;
		if (
			!isNsid(collection) ||
			(write.rkey !== undefined && !isRecordKey(write.rkey))
		)
			throw new Error("InvalidRecord");
		const create = write.$type === prefix + "create";
		const put = write.$type === prefix + "put";
		const remove = write.$type === prefix + "delete";
		if (
			(!create && !write.rkey) ||
			!(create || put || remove || write.$type === prefix + "update")
		)
			throw new Error("InvalidRequest");
		let rkey = write.rkey ?? now();
		let path = collection + "/" + rkey;
		const lookup = async () =>
			changes.has(path)
				? changes.get(path)!.current
				: (repo?.data.get(path) ?? null);
		let previous = await lookup();
		for (
			let i = 0;
			create && previous && write.rkey === undefined && i < 4;
			i++
		) {
			rkey = now();
			path = collection + "/" + rkey;
			previous = await lookup();
		}
		if (
			swapRecord !== undefined &&
			swapRecord !== (previous?.toString() ?? null)
		)
			throw new Error("InvalidSwap");
		if (create && previous) throw new Error("RecordAlreadyExists");
		const action = remove
			? WriteOpAction.Delete
			: create || (put && !previous)
				? WriteOpAction.Create
				: WriteOpAction.Update;
		if (!permissions.allowsRepo({ collection, action }))
			throw new Error("InsufficientScope");
		if (!previous && action === WriteOpAction.Update)
			throw new Error("InvalidRecord");
		const result: Result = { $type: prefix + action + "Result" };
		results.push(result);
		if (remove && !previous) continue;
		const uri = `at://${did}/${collection}/${rkey}`;
		const pictures = remove
			? new Map<string, Picture>()
			: recordPictures(collection, write.value);
		for (const picture of pictures.values())
			publication.require(picture, intents?.[picture.cid]);
		const op: RecordWriteOp =
			action === WriteOpAction.Delete
				? { action, collection, rkey }
				: {
						action,
						collection,
						rkey,
						record: jsonToLex(write.value as Parameters<typeof jsonToLex>[0], {
							strict: true,
						}) as Record<string, unknown>,
					};
		const current =
			op.action === WriteOpAction.Delete ? null : await cidForRecord(op.record);
		if (current) {
			result.uri = uri;
			result.cid = current.toString();
			if (validationStatus !== undefined)
				result.validationStatus = validationStatus;
		}
		const prior = changes.get(path);
		changes.set(path, {
			original: prior ? prior.original : previous,
			current,
			op,
		});
		replacements.set(uri, { recordCid: current?.toString() ?? null, pictures });
	}
	if (!changes.size) return null;

	// Sequence only the net change at a repeated path. Intermediate results
	// still carry the CID of the exact value that operation wrote.
	const eventOps: CommitData["ops"] = [];
	const collections = new Map<string, boolean>();
	const blobs = new Set<string>();
	for (const { original, current, op } of changes.values()) {
		if (current) collections.set(op.collection, true);
		else if (!collections.has(op.collection))
			collections.set(op.collection, false);
		if (!original && !current) continue;
		if (original && current && original.equals(current)) continue;
		if (op.action === WriteOpAction.Delete)
			eventOps.push({ ...op, cid: null, prev: original! });
		else
			eventOps.push({
				...op,
				action: original ? WriteOpAction.Update : WriteOpAction.Create,
				cid: current,
				...(original ? { prev: original } : {}),
			});
	}
	// A retry of an already-applied replacement must not mint a second
	// revision. Preconditions were checked above, including explicit null.
	if (!eventOps.length && repo) {
		storage.durable.transactionSync(() => publication.confirm());
		return {
			event: null,
			result: {
				commit: { cid: repo.cid.toString(), rev: repo.commit.rev },
				results,
			},
		};
	}
	for (const [collection, present] of collections) {
		if (present || !repo) continue;
		// At most changes.size old leaves could have disappeared.
		const leaves = await listCollectionLeaves(repo.data, collection, {
			limit: changes.size + 1,
		});
		collections.set(
			collection,
			leaves.some((leaf) => !changes.has(leaf.key)),
		);
	}
	for (const record of replacements.values())
		for (const cid of record.pictures.keys()) blobs.add(cid);
	const commit = repo
		? await repo.formatCommit(eventOps, keypair)
		: await Repo.formatInitCommit(
				new MemoryBlockstore(),
				did,
				keypair,
				eventOps.map((op) => {
					if (op.action !== WriteOpAction.Create)
						throw new Error("InvalidSwap");
					return op;
				}),
			);
	const prepared = await sequencer.prepareCommit({
		did,
		commit: commit.cid,
		rev: commit.rev,
		since: publication.rev,
		prevData: repo?.commit.data ?? null,
		newBlocks: commit.newBlocks,
		relevantBlocks: commit.relevantBlocks,
		ops: eventOps,
		blobs: Array.from(blobs, (cid) => CID.parse(cid)),
	});
	const files = publication
		.privateFiles()
		.filter((file) => blobs.has(file.cid));
	if (files.length) await verify(files);

	const event = storage.durable.transactionSync(() => {
		publication.confirm();
		publication.replace(replacements);
		storage.writeMemberBlocks(commit);
		for (const [collection, present] of collections) {
			if (present) storage.addCollection(collection);
			else storage.removeCollection(collection);
		}
		const event = sequencer.insertCommit(prepared);
		storage.finishMemberCommit(commit);
		return event;
	});
	return {
		event,
		result: {
			commit: { cid: commit.cid.toString(), rev: commit.rev },
			results,
		},
	};
}
