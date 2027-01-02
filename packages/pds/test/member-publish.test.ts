import { createExecutionContext, evictDurableObject } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { Sequencer } from "../src/repo/sequencer";
import { now } from "@atcute/tid";
import { account, approval, identity, retire } from "./member-approval";
import { env, runInDurableObject, worker } from "./helpers";
import { mediaMember, plainMember, slots } from "./fixtures/pds-worker/members";
import { observe, png, jpg, second, countedMember } from "./member-pictures";
import { bindMember, mediaStore } from "../src/account-routing";
import {
	fetchMember,
	readMemberPicture,
	collectMemberMedia,
	importMemberRepository,
	retireMemberWriter,
	readMemberMediaUsage,
	type MemberEnv,
} from "../src/index";
import { pictureCid } from "../src/member-media-storage";
import type { BlobRef } from "../src/repo/blobs";

const rows = slots(env);
const member = (i: number, storage = env.BLOBS!) =>
	mediaMember(rows[i % 6]!, storage, 7 + Math.floor(i / 6));
const collection = "app.bsky.feed.post";
const base = "/xrpc/com.atproto.repo.";
const scope = "atproto transition:generic blob:image/*";
const allow = async () => true;
const day = 86400000;

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function post(...blobs: BlobRef[]) {
	return {
		$type: collection,
		text: "first",
		createdAt: "2026-12-29T00:00:00Z",
		embed: {
			$type: "app.bsky.embed.images",
			images: blobs.map((image) => ({ image, alt: "Picture" })),
		},
	};
}
function variant(n: number) {
	const bytes = jpg.slice();
	bytes[7] = n + 1;
	return bytes;
}
async function publisher(row: MemberEnv, permission = scope) {
	const flow = await approval(row, identity(), permission);
	const receipt = await flow.register();
	const tokens = await flow.exchange();
	const send = (name: string, body: object, target = row) =>
		flow.resource(tokens, base + name, target, { repo: target.DID, ...body });
	const attemptUpload = async (bytes: Uint8Array, intent: string) => {
		const cid = await pictureCid(bytes);
		return flow.resource(
			tokens,
			base + "uploadBlob",
			{ ...row, MEDIA_APPROVAL: { cid, intent } },
			undefined,
			undefined,
			{ data: bytes, type: "image/png" },
		);
	};
	const upload = async (bytes: Uint8Array = png, intent = "draft") => {
		const res = await attemptUpload(bytes, intent);
		expect(res.status).toBe(200);
		return (await res.json<{ blob: BlobRef }>()).blob;
	};
	const create = (rkey: string, ...blobs: BlobRef[]) =>
		send("createRecord", { collection, rkey, record: post(...blobs) });
	const remove = (rkey: string) => send("deleteRecord", { collection, rkey });
	return { send, upload, attemptUpload, create, remove, receipt };
}

function read(row: MemberEnv, cid?: string, query = "") {
	return fetchMember(
		new Request(
			"https://" +
				row.PDS_HOSTNAME +
				"/xrpc/com.atproto.sync." +
				(cid === undefined ? "listBlobs" : "getBlob") +
				"?did=" +
				row.DID +
				(cid === undefined ? "" : "&cid=" + cid) +
				query,
		),
		row,
		createExecutionContext(),
	);
}

async function success(response: Response) {
	const body = await response.json<{
		cid: string;
		uri: string;
		commit: { cid: string; rev: string };
		results: { cid: string }[];
	}>();
	expect(response.status, JSON.stringify(body)).toBe(200);
	expect(response.headers.get("Cache-Control")).toBe("no-store");
	return body;
}
async function error(res: Response, code: string) {
	expect(res.headers.get("Cache-Control")).toBe("no-store");
	expect(await res.json()).toMatchObject({ error: code });
	expect(res.ok).toBe(false);
}

function snapshot(row: MemberEnv) {
	return runInDurableObject(account(row), async (_, ctx) => {
		const sql = ctx.storage.sql;
		return {
			head: sql.exec("SELECT root_cid,rev FROM repo_state").one(),
			index: sql.exec("SELECT * FROM member_media").one(),
			blocks: sql.exec("SELECT cid FROM blocks ORDER BY cid").toArray(),
			collections: sql
				.exec("SELECT * FROM collections ORDER BY collection")
				.toArray(),
			refs: sql
				.exec("SELECT * FROM record_blob ORDER BY recordUri,blobCid")
				.toArray(),
			files: sql.exec("SELECT * FROM member_file ORDER BY cid").toArray(),
			stages: sql.exec("SELECT * FROM member_stage ORDER BY intent").toArray(),
			events: sql
				.exec("SELECT seq FROM firehose_events ORDER BY seq")
				.toArray(),
		};
	});
}

it("measures six account calls and four then zero then zero storage reads", async () => {
	const { storage, get, put } = observe();
	const a = member(0, storage),
		calls: string[] = [];
	const { send, upload } = await publisher(a);
	const target = countedMember(a, calls);
	const record = post(
		await upload(),
		await upload(second, "b"),
		await upload(jpg, "c"),
		await upload(variant(2), "d"),
	);
	const rkey = now();
	const steps = [
		"confirmMember",
		"authStore",
		"getTokenByAccess",
		"checkAndSaveNonce",
		"repo",
		"publish",
	];
	const created = await success(
		await send("createRecord", { collection, rkey, record }, target),
	);
	expect(calls.splice(0)).toEqual(steps);
	expect(get).toHaveBeenCalledTimes(4);
	expect(put).toHaveBeenCalledTimes(4);
	const first = await snapshot(a);
	expect(first.refs).toHaveLength(4);
	expect(first.stages).toEqual([]);
	expect(
		first.refs.every(
			(r) =>
				r.recordUri === created.uri &&
				r.recordCid === created.cid &&
				r.visible === 1,
		),
	).toBe(true);
	expect(first.index.indexedHead).toBe(created.commit.cid);
	const edited = await success(
		await send(
			"putRecord",
			{
				collection,
				rkey,
				record: { ...record, text: "edited" },
				swapRecord: created.cid,
				swapCommit: created.commit.cid,
			},
			target,
		),
	);
	expect(calls.splice(0)).toEqual(steps);
	expect(get).toHaveBeenCalledTimes(4);
	expect(edited.cid).not.toBe(created.cid);
	expect((await snapshot(a)).refs.map((r) => r.recordCid)).toEqual(
		Array(4).fill(edited.cid),
	);
	await success(
		await send(
			"deleteRecord",
			{ collection, rkey, swapRecord: edited.cid },
			target,
		),
	);
	expect(calls).toEqual(steps);
	expect(get).toHaveBeenCalledTimes(4);
	expect(put).toHaveBeenCalledTimes(4);
	const end = await snapshot(a);
	expect(end.refs).toEqual([]);
	expect(end.collections).toEqual([]);
	expect(end.events).toHaveLength(3);
});

async function denied(res: Response) {
	expect(res.status).toBe(404);
	expect(await res.text()).toBe("");
	expect(res.headers.get("Location")).toBeNull();
	expect(res.headers.get("Cache-Control")).toBe("no-store");
}
const batchOp = (action: string, rkey: string, value?: unknown) => ({
	$type: "com.atproto.repo.applyWrites#" + action,
	collection,
	rkey,
	value,
});
function change(row: MemberEnv, sql: string) {
	return runInDurableObject(account(row), async (_, ctx) => {
		ctx.storage.sql.exec(sql);
	});
}

it("keeps the second identical post readable and withdraws the last even with a draft", async () => {
	const a = member(1);
	const { create, remove, upload } = await publisher(a);
	const blob = await upload(),
		cid = blob.ref.$link;
	await denied(await read(a, cid));
	const first = now(),
		last = now();
	await success(await create(first, blob));
	await success(await create(last, blob));
	expect((await snapshot(a)).refs).toHaveLength(2);
	expect(await (await read(a)).json()).toEqual({ cids: [cid] });
	await success(await remove(first));
	expect((await snapshot(a)).refs).toHaveLength(1);
	using repo = await account(a).repo();
	expect((await repo.getRecord(collection, last))?.record).toMatchObject({
		text: "first",
	});
	expect(await readMemberPicture(a, cid, allow)).toEqual({
		bytes: png,
		mimeType: "image/png",
		size: png.length,
	});
	const redirect = await read(a, cid);
	expect(redirect.status).toBe(307);
	expect(redirect.headers.get("Cache-Control")).toBe("no-store");
	const url = new URL(redirect.headers.get("Location")!);
	expect(url.origin).toBe(a.MEDIA.origin);
	expect(url.searchParams.get("did")).toBe(a.DID);
	expect(url.searchParams.get("cid")).toBe(cid);
	await upload(png, "new-draft");
	await success(await remove(last));
	await denied(await read(a, cid));
	expect(
		await readMemberPicture(a, url.searchParams.get("cid")!, allow),
	).toBeNull();
	expect(await (await read(a)).json()).toEqual({ cids: [] });
	const state = await snapshot(a);
	expect(state.refs).toEqual([]);
	expect(state.stages).toMatchObject([{ intent: "new-draft" }]);
	expect(state.files[0]!.due).toBe(Number(state.stages[0]!.expires) + 2 * day);
});

it("isolates the same bytes for two members and refuses foreign reads", async () => {
	const { get, storage } = observe();
	const a = member(2, storage),
		b = member(3, storage);
	const left = await publisher(a),
		right = await publisher(b);
	const blob = await left.upload(),
		cid = blob.ref.$link;
	await error(await right.create(now(), blob), "MediaNotFound");
	await success(await left.create(now(), blob));
	await denied(await read(b, cid));
	expect(await right.upload()).toEqual(blob);
	await denied(await read(b, cid));
	const key = now();
	await success(await right.create(key, blob));
	expect(get.mock.calls.map((x) => x[0].split("/")[2])).toEqual([
		account(a).id.toString(),
		account(b).id.toString(),
	]);
	await success(await right.remove(key));
	expect(await readMemberPicture(b, cid, allow)).toBeNull();
	expect((await read(a, cid)).status).toBe(307);
	for (const id of ["", cid + "x", "bad", await pictureCid(second)])
		await denied(await read(a, id));
	await denied(await read(a, cid, "&did=" + b.DID));
	await denied(await read(a, cid, "&cid=" + cid));
	await denied(
		await fetchMember(
			new Request(
				"https://" +
					a.PDS_HOSTNAME +
					"/xrpc/com.atproto.sync.getBlob?did=" +
					b.DID +
					"&cid=" +
					cid,
			),
			a,
			createExecutionContext(),
		),
	);
	await denied(
		await fetchMember(
			new Request(
				"https://other.invalid/xrpc/com.atproto.sync.getBlob?did=" +
					a.DID +
					"&cid=" +
					cid,
			),
			a,
			createExecutionContext(),
		),
	);
});

it("rejects stale replacement and conditional batch before reading storage", async () => {
	const { get, storage } = observe();
	const a = member(4, storage);
	const { create, send, upload } = await publisher(a);
	const rkey = now(),
		initial = await success(await create(rkey, await upload()));
	const next = await upload(second, "next");
	const before = await snapshot(a);
	await error(
		await send("putRecord", {
			collection,
			rkey,
			record: post(next),
			swapRecord: initial.commit.cid,
		}),
		"InvalidSwap",
	);
	await error(
		await send("applyWrites", {
			writes: [batchOp("delete", rkey), batchOp("create", now(), post(next))],
			swapCommit: initial.cid,
		}),
		"InvalidSwap",
	);
	await error(
		await send("deleteRecord", {
			collection,
			rkey,
			swapRecord: initial.commit.cid,
		}),
		"InvalidSwap",
	);
	await error(
		await send("applyWrites", {
			writes: [
				batchOp("update", rkey, post(next)),
				batchOp("create", rkey, post(next)),
			],
		}),
		"RecordAlreadyExists",
	);
	expect(get).toHaveBeenCalledTimes(1);
	expect(await snapshot(a)).toEqual(before);
});

it("moves a live picture within a batch and keeps only the final repeated path", async () => {
	const { get, storage } = observe();
	const a = member(5, storage);
	const { create, send, upload } = await publisher(a);
	const first = now(),
		next = now();
	const image = await upload(),
		other = await upload(second, "other");
	const initial = await success(await create(first, image));
	const moved = await success(
		await send("applyWrites", {
			swapCommit: initial.commit.cid,
			writes: [
				batchOp("delete", first),
				batchOp("create", next, post(image)),
				batchOp("update", next, post(other)),
				batchOp("update", next, post(image, image)),
			],
		}),
	);
	expect(moved.results).toHaveLength(4);
	expect(get).toHaveBeenCalledTimes(1);
	const state = await snapshot(a);
	expect(state.refs).toMatchObject([
		{
			recordUri: "at://" + a.DID + "/" + collection + "/" + next,
			recordCid: moved.results[3]!.cid,
			blobCid: image.ref.$link,
		},
	]);
	expect(state.files.find((f) => f.cid === image.ref.$link)!.due).toBeNull();
	expect(state.stages).toMatchObject([{ intent: "other" }]);
	const replaced = await success(
		await send("applyWrites", {
			writes: [batchOp("delete", next), batchOp("create", next, post(other))],
		}),
	);
	expect((await snapshot(a)).refs).toMatchObject([
		{ recordCid: replaced.results[1]!.cid, blobCid: other.ref.$link },
	]);
	await denied(await read(a, image.ref.$link));
});

it("survives a lost commit answer and the same create after restart", async () => {
	const a = member(6);
	const { upload, create } = await publisher(a);
	const blob = await upload(),
		rkey = now();
	const result = await create(rkey, blob);
	await result.body?.cancel();
	const before = await snapshot(a);
	expect(before.events).toHaveLength(1);
	await evictDurableObject(account(a));
	await error(await create(rkey, blob), "RecordAlreadyExists");
	expect(await snapshot(a)).toEqual(before);
	using repo = await account(a).repo();
	expect((await repo.getStatus()).head).toBe(before.head.root_cid);
	expect((await repo.getRecord(collection, rkey))?.cid).toBe(
		before.refs[0]?.recordCid,
	);
});

function draftMember(i: number, bucket = env.BLOBS!) {
	vi.useFakeTimers({ toFake: ["Date"] });
	return mediaMember(rows[i]!, bucket, 32);
}

it("keeps a picture published just before the draft deadline through collection", async () => {
	const a = draftMember(0);
	const end = Date.now() + 3_600_000;
	const blob = await (await publisher(a)).upload();
	vi.setSystemTime(end - 1);
	await success(await (await publisher(a)).create(now(), blob));
	const next = await runInDurableObject(account(a), async (_, ctx) =>
		ctx.storage.getAlarm(),
	);
	vi.setSystemTime(end);
	expect((await collectMemberMedia(a)).deleted).toBe(0);
	expect(next).toBeGreaterThan(end);
	expect((await snapshot(a)).files).toMatchObject([
		{ everReferenced: 1, due: null },
	]);
	vi.setSystemTime(end + 4 * day);
	expect((await collectMemberMedia(a)).deleted).toBe(0);
	expect((await readMemberPicture(a, blob.ref.$link, allow))?.bytes).toEqual(
		png,
	);
});

it("keeps full grace after withdrawal and never shortens a restaged publication", async () => {
	const a = draftMember(1);
	const first = await publisher(a);
	const key = now();
	const blob = await first.upload();
	await success(await first.create(key, blob));
	vi.setSystemTime(Date.now() + 1000);
	await success(await first.remove(key));
	const withdrawn = Date.now();
	await evictDurableObject(account(a));
	vi.setSystemTime(withdrawn + 2 * day - 1);
	expect((await collectMemberMedia(a)).deleted).toBe(0);
	expect((await snapshot(a)).files[0]!.due).toBe(withdrawn + 2 * day);
	await (await publisher(a)).upload();
	const end = Date.now() + 3 * day;
	vi.setSystemTime(end - 1);
	expect((await collectMemberMedia(a)).deleted).toBe(0);
	vi.setSystemTime(end);
	expect((await collectMemberMedia(a)).deleted).toBe(1);
	// Identical bytes uploaded after confirmed deletion are a new incarnation.
	await (await publisher(a)).upload();
	vi.setSystemTime(end + 3_600_000);
	expect((await collectMemberMedia(a)).deleted).toBe(1);
});

it.each(["publication", "collection"])(
	"rechecks a draft at the exact deadline with %s first",
	async (first) => {
		const { storage, get } = observe();
		const a = draftMember(first === "publication" ? 2 : 3, storage);
		const end = Date.now() + 3_600_000;
		const blob = await (await publisher(a)).upload();
		vi.setSystemTime(end - 1);
		const { create } = await publisher(a);
		// Verification began with a valid stage. Race the final synchronous
		// commit against collection at exactly the exclusive end.
		let deleted: number | undefined;
		get.mockImplementationOnce(async (key) => {
			const bytes = await env.BLOBS!.get(key);
			vi.setSystemTime(end);
			if (first === "collection")
				deleted = (await collectMemberMedia(a)).deleted;
			return bytes;
		});
		await error(
			await create(now(), blob),
			first === "collection" ? "MediaNotFound" : "MediaStageExpired",
		);
		if (first === "publication")
			deleted = (await collectMemberMedia(a)).deleted;
		expect(deleted).toBe(1);
		expect(await snapshot(a)).toMatchObject({
			refs: [],
			events: [],
			files: [],
			stages: [],
		});
	},
);

it("rejects a stale draft claim after renewal and publication win", async () => {
	const a = draftMember(4);
	await (await publisher(a)).upload();
	vi.setSystemTime(Date.now() + 3_600_000);
	using ledger = await mediaStore(await bindMember(a));
	const [file] = await ledger.inventory();
	expect(file).toBeDefined();
	const client = await publisher(a);
	const blob = await client.upload();
	await success(await client.create(now(), blob));
	expect(await ledger.claim(file!)).toBe(false);
	expect((await readMemberPicture(a, blob.ref.$link, allow))?.bytes).toEqual(
		png,
	);
});

it("distinguishes an expired stage from a file never uploaded", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const a = member(7);
	const blob = await (await publisher(a)).upload();
	vi.setSystemTime(Date.now() + day);
	const { create, upload } = await publisher(a);
	await error(await create(now(), blob), "MediaStageExpired");
	await collectMemberMedia(a);
	await error(await create(now(), blob), "MediaStageExpired");
	await error(
		await create(now(), { ...blob, ref: { $link: await pictureCid(second) } }),
		"MediaNotFound",
	);
	expect((await snapshot(a)).events).toEqual([]);
	await success(await create(now(), await upload()));
});

it("rechecks retirement during verification before the first root", async () => {
	const { get, storage } = observe();
	const a = member(8, storage);
	const { receipt, upload, create } = await publisher(a);
	const blob = await upload(),
		before = await snapshot(a);
	get.mockImplementationOnce(async (key) => {
		expect(await retire(receipt, a)).toBe("tokens");
		return env.BLOBS!.get(key);
	});
	await error(await create(now(), blob), "InvalidGrant");
	expect(await snapshot(a)).toEqual(before);
	expect(before.head.root_cid).toBeNull();
});

it.each([
	["stage", "UPDATE member_stage SET expires=0", "MediaStageExpired"],
	[
		"incarnation",
		"UPDATE member_file SET incarnation='invalid'",
		"MediaConflict",
	],
	[
		"generation",
		"UPDATE member_media SET generation=generation+1,indexedGeneration=indexedGeneration+1",
		"InvalidSwap",
	],
	["active", "UPDATE repo_state SET active=0", "MediaClosed"],
	[
		"head",
		"UPDATE repo_state SET root_cid='changed'; UPDATE member_media SET phase='ready',indexedHead='changed',generation=generation-1",
		"InvalidSwap",
	],
] as const)("rechecks %s inside the transaction", async (name, sql, code) => {
	const { get, storage } = observe();
	const a = member(
		9 + ["stage", "incarnation", "generation", "active", "head"].indexOf(name),
		storage,
	);
	const { upload, create } = await publisher(a);
	const blob = await upload();
	get.mockImplementationOnce(async (key) => {
		await change(a, sql);
		return env.BLOBS!.get(key);
	});
	await error(await create(now(), blob), code);
	expect((await snapshot(a)).refs).toEqual([]);
});

it("rejects corrupt bytes before publication and while downloading", async () => {
	const { get, storage } = observe();
	const a = member(14, storage);
	const { create, upload } = await publisher(a);
	const blob = await upload();
	const corrupt = async () =>
		({
			size: png.length,
			body: new Response(new Uint8Array(png.length)).body,
		}) as R2ObjectBody;
	const before = await snapshot(a);
	get.mockImplementationOnce(corrupt);
	await error(await create(now(), blob), "MediaUnavailable");
	expect(await snapshot(a)).toEqual(before);
	await success(await create(now(), blob));
	get.mockImplementationOnce(corrupt);
	await expect(readMemberPicture(a, blob.ref.$link, allow)).rejects.toThrow();
	get.mockResolvedValueOnce(null);
	await expect(readMemberPicture(a, blob.ref.$link, allow)).rejects.toThrow(
		"MediaUnavailable",
	);
});

it.each([
	["ref removal", 32, "DELETE ON record_blob"],
	["ref insertion", 33, "INSERT ON record_blob"],
	["stage consumption", 34, "DELETE ON member_stage"],
	["protection", 35, "UPDATE OF due ON member_file WHEN NEW.due IS NULL"],
	["last removal", 36, "UPDATE OF due ON member_file WHEN NEW.due IS NOT NULL"],
	["block insertion", 37, "INSERT ON blocks"],
	["block deletion", 38, "DELETE ON blocks"],
	["root", 39, "UPDATE OF root_cid ON repo_state"],
	["collection removal", 40, "DELETE ON collections"],
	["collection insertion", 41, "INSERT ON collections"],
	["firehose", 42, "INSERT ON firehose_events"],
	["ready stamp", 43, "UPDATE OF indexedHead ON member_media"],
] as const)("rolls back at %s", async (label, slot, point) => {
	const a = member(slot);
	const { upload, create, send } = await publisher(a);
	const key = now();
	const old = await upload(png, "old");
	await success(await create(key, old));
	const next = await upload(second, "next");
	const before = await snapshot(a);
	await change(
		a,
		"CREATE TRIGGER interrupt AFTER " +
			point +
			" BEGIN SELECT RAISE(FAIL,'simulated interruption'); END",
	);
	try {
		const res = await send("applyWrites", {
			writes: [
				batchOp("delete", key),
				{
					$type: "com.atproto.repo.applyWrites#create",
					collection: "app.bsky.actor.profile",
					rkey: "self",
					value: { $type: "app.bsky.actor.profile", avatar: next },
				},
			],
		});
		expect(await snapshot(a), label).toEqual(before);
		await error(res, "MediaUnavailable");
		expect((await read(a, old.ref.$link)).status).toBe(307);
		await denied(await read(a, next.ref.$link));
	} finally {
		await change(a, "DROP TRIGGER interrupt");
	}
	await success(
		await send("putRecord", { collection, rkey: key, record: post(next) }),
	);
	await success(await send("deleteRecord", { collection, rkey: key }));
});

it("revokes a redirect while the last post is deleted during download", async () => {
	const { storage, get } = observe();
	const a = member(16, storage);
	const { create, remove, upload } = await publisher(a);
	const blob = await upload(),
		key = now();
	await success(await create(key, blob));
	const url = new URL((await read(a, blob.ref.$link)).headers.get("Location")!);
	get.mockImplementationOnce(async (name) => {
		const stored = await env.BLOBS!.get(name);
		await success(await remove(key));
		return stored;
	});
	const cid = url.searchParams.get("cid")!;
	expect(await readMemberPicture(a, cid, allow)).toBeNull();
	expect(await readMemberPicture(a, cid, allow)).toBeNull();
	expect(get).toHaveBeenCalledTimes(2);
});

it("rechecks the directory on both sides of a download", async () => {
	const { storage, get } = observe();
	const a = member(17, storage);
	const { create, upload } = await publisher(a);
	const blob = await upload(),
		cid = blob.ref.$link;
	await success(await create(now(), blob));
	const permission = vi.fn(allow).mockResolvedValueOnce(false);
	expect(await readMemberPicture(a, cid, permission)).toBeNull();
	expect(get).toHaveBeenCalledTimes(1);
	permission.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
	expect(await readMemberPicture(a, cid, permission)).toBeNull();
	expect(get).toHaveBeenCalledTimes(2);
	permission.mockRejectedValueOnce(new Error("directory offline"));
	await expect(readMemberPicture(a, cid, permission)).rejects.toThrow(
		"directory offline",
	);
});

it("suspends during download and stays withdrawn after departure and restart", async () => {
	const { storage, get } = observe();
	const a = member(18, storage);
	const { create, upload } = await publisher(a);
	const blob = await upload(),
		cid = blob.ref.$link;
	await success(await create(now(), blob));
	get.mockImplementationOnce(async (name) => {
		using repo = await account(a).repo();
		await repo.deactivateAccount();
		return env.BLOBS!.get(name);
	});
	expect(await readMemberPicture(a, cid, allow)).toBeNull();
	await evictDurableObject(account(a));
	await denied(await read(a, cid));
	await denied(await read(a));
	expect(await readMemberPicture(a, cid, allow)).toBeNull();
	const departed = { ...a, MEMBER: { ...a.MEMBER, active: false } };
	await denied(await read(departed, cid));
	expect(await readMemberPicture(departed, cid, allow)).toBeNull();
	expect(get).toHaveBeenCalledTimes(2);
});

it("does not turn an unreadable index into an empty list or permission", async () => {
	const a = member(19);
	const { create, upload } = await publisher(a);
	const blob = await upload(),
		cid = blob.ref.$link;
	await success(await create(now(), blob));
	await change(a, "DROP TABLE record_blob");
	await error(await read(a), "MediaUnavailable");
	const get = await read(a, cid);
	expect(get.status).toBe(503);
	expect(get.headers.get("Cache-Control")).toBe("no-store");
	await expect(readMemberPicture(a, cid, allow)).rejects.toThrow();
});

it("closes on a same-head old writer even if it stamps ready", async () => {
	const a = member(20);
	const { create, upload } = await publisher(a);
	const blob = await upload(),
		cid = blob.ref.$link;
	await success(await create(now(), blob));
	await change(
		a,
		"UPDATE repo_state SET root_cid=root_cid; UPDATE member_media SET phase='ready',indexedHead=(SELECT root_cid FROM repo_state)",
	);
	await evictDurableObject(account(a));
	expect((await snapshot(a)).index.phase).toBe("closed");
	await error(await read(a), "MediaUnavailable");
	expect((await read(a, cid)).status).toBe(503);
	await error(await create(now(), blob), "MediaClosed");
});

it("pages distinct visible CIDs and continues after a write between pages", async () => {
	const a = member(21);
	const { create, upload, remove } = await publisher(a);
	const keys: string[] = [],
		cids: string[] = [];
	for (let n = 0; n < 17; n++) {
		const key = now(),
			blob = await upload(variant(n), "item" + n);
		keys.push(key);
		cids.push(blob.ref.$link);
		await success(await create(key, blob, blob));
	}
	await upload();
	const res = await read(a, undefined, "&limit=16");
	expect(res.headers.get("Cache-Control")).toBe("no-store");
	const first = await res.json<{ cids: string[]; cursor: string }>();
	expect(first.cids).toEqual(cids.sort().slice(0, 16));
	const query = "&cursor=" + encodeURIComponent(first.cursor);
	expect(await (await read(a, undefined, query)).json()).toEqual({
		cids: cids.slice(16),
	});
	// A write between two pages must not send a transfer back to the start.
	await success(await create(now()));
	expect(await (await read(a, undefined, query)).json()).toEqual({
		cids: cids.slice(16),
	});
	expect(await (await read(a)).json()).toEqual({ cids });
	expect(await (await read(member(22), undefined, query)).json()).toEqual({
		cids: [],
	});
	await error(await read(a, undefined, "&cursor=x"), "InvalidCursor");
	for (const limit of ["0", "x"])
		await error(await read(a, undefined, "&limit=" + limit), "InvalidRequest");
	await success(await remove(keys[0]!));
	const rest = await (await read(a)).json<{ cids: string[] }>();
	expect(rest.cids).toHaveLength(16);
});

it("waits 48 hours from last removal and rechecks a racing publication", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const a = member(23);
	const start = Date.now();
	const first = await publisher(a);
	const key = now(),
		blob = await first.upload();
	await success(await first.create(key, blob));
	vi.setSystemTime(start + 5 * day);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	await success(await (await publisher(a)).remove(key));
	expect((await snapshot(a)).files[0]!.due).toBe(start + 7 * day);
	vi.setSystemTime(start + 7 * day - 1);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	vi.setSystemTime(start + 7 * day);
	using ledger = await mediaStore(await bindMember(a));
	const candidates = await ledger.inventory();
	expect(candidates).toHaveLength(1);
	const retry = await publisher(a);
	await success(await retry.create(key, await retry.upload()));
	expect(await ledger.claim(candidates[0]!)).toBe(false);
	expect(await readMemberPicture(a, blob.ref.$link, allow)).toMatchObject({
		size: png.length,
	});
	await success(await retry.remove(key));
	vi.setSystemTime(start + 9 * day);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 1, failed: 0 });
	expect((await snapshot(a)).index.usedObjects).toBe(0);
});

it("consumes only the selected attachment and protects another draft", async () => {
	const a = member(24);
	const { upload, send } = await publisher(a);
	const blob = await upload(png, "other");
	await upload(png, "publish");
	await success(
		await send(
			"createRecord",
			{ collection, rkey: now(), record: post(blob) },
			{ ...a, MEDIA_INTENTS: { [blob.ref.$link]: "publish" } },
		),
	);
	expect((await snapshot(a)).stages).toMatchObject([{ intent: "other" }]);
});

it("rejects concealed, legacy, unsupported and malformed attachments with validation off", async () => {
	const a = member(25);
	const { send, upload } = await publisher(a);
	const blob = await upload(),
		cid = blob.ref.$link;
	const good = post(blob);
	const before = await snapshot(a);
	for (const record of [
		{ ...good, extra: { nested: [blob] } },
		{ ...good, hidden: { cid, mimeType: blob.mimeType } },
		{ ...good, hidden: blob.ref },
		{ ...good, hidden: { $type: "blob" } },
		{ ...good, hidden: cid },
		{ ...good, embed: { $type: "app.bsky.embed.video", video: blob } },
		{ ...good, embed: { $type: "app.bsky.embed.external", thumb: blob } },
		{ ...good, embed: { images: [{ image: blob }] } },
		post({ ...blob, size: blob.size + 1 }),
		post({ ...blob, mimeType: "image/jpeg" }),
		post({ ...blob, ref: { $link: "incorrect" } }),
		post({ ...blob, ref: { ...blob.ref, extra: blob } } as BlobRef),
		post({ ...blob, hidden: blob } as BlobRef),
		post(blob, blob, blob, blob, blob),
		post({ ...blob, $type: undefined } as unknown as BlobRef),
		post({ ...blob, size: 1_000_001 }),
	]) {
		await error(
			await send("putRecord", {
				collection,
				rkey: now(),
				record,
				validate: false,
			}),
			"InvalidRecord",
		);
	}
	await error(
		await send("applyWrites", {
			writes: [
				batchOp("create", now(), good),
				batchOp("create", now(), { ...good, secret: blob }),
			],
			validate: false,
		}),
		"InvalidRecord",
	);
	await error(
		await send("createRecord", {
			collection: "invalid.example.other",
			record: { avatar: blob },
			validate: false,
		}),
		"InvalidRecord",
	);
	expect(await snapshot(a)).toEqual(before);
});

it("uses only allowed picture positions including quoted media and thumbnails", async () => {
	const a = member(26);
	const { upload, send } = await publisher(a);
	const blob = await upload();
	const external = {
		$type: "app.bsky.embed.external",
		external: {
			thumb: blob,
			title: "link",
			description: "",
			uri: "https://link.invalid/",
		},
	};
	const created = await success(
		await send("putRecord", {
			collection,
			rkey: now(),
			record: { ...post(), embed: external },
		}),
	);
	const quote = {
		$type: "app.bsky.embed.recordWithMedia",
		record: { record: { uri: created.uri, cid: created.cid } },
		media: post(blob).embed,
	};
	await success(
		await send("createRecord", {
			collection,
			record: { ...post(), embed: quote },
		}),
	);
	await success(
		await send("putRecord", {
			collection: "app.bsky.actor.profile",
			rkey: "self",
			record: { banner: blob, avatar: blob },
		}),
	);
	expect((await snapshot(a)).refs).toHaveLength(3);
});

it("leaves the member without MEDIA and standalone record and blob paths unchanged", async () => {
	const plain = plainMember(rows[5]!);
	const file = {
		$type: "blob",
		mimeType: "image/png",
		ref: { $link: await pictureCid(png) },
		size: png.length,
	} as BlobRef;
	for (const standalone of [false, true]) {
		const row = standalone ? env : plain;
		const send = (method: string, body: BodyInit, type: string) => {
			const req = new Request(
				"https://" +
					(standalone ? "standalone.invalid" : plain.PDS_HOSTNAME) +
					base +
					method,
				{
					method: "POST",
					body,
					headers: {
						"Content-Type": type,
						Authorization: "Bearer " + row.AUTH_TOKEN,
					},
				},
			);
			return standalone
				? worker.fetch(req, { ...env, RELAYS: "disabled" })
				: fetchMember(req, plain, createExecutionContext());
		};
		if (standalone)
			expect((await send("uploadBlob", png, "image/png")).status).toBe(200);
		const key = now();
		const res = await send(
			"createRecord",
			JSON.stringify({
				repo: row.DID,
				collection,
				rkey: key,
				record: post(file),
			}),
			"application/json",
		);
		expect(res.status).toBe(200);
		if (standalone)
			expect(
				await env.BLOBS!.head(env.DID + "/" + file.ref.$link),
			).not.toBeNull();
		else {
			using repo = await account(plain).repo();
			expect((await repo.listReferencedBlobs(16)).blobs).toEqual([]);
		}
		expect(
			(
				await send(
					"deleteRecord",
					JSON.stringify({ repo: row.DID, collection, rkey: key }),
					"application/json",
				)
			).status,
		).toBe(200);
	}
});

it("bounds reads to a separate proven origin and rejects the wrong grant", async () => {
	const a = member(27);
	const { upload, create } = await publisher(a);
	const blob = await upload();
	const weak = await publisher(a, "atproto transition:generic");
	await error(await weak.create(now(), blob), "InsufficientScope");
	await success(await create(now(), blob));
	for (const origin of [
		"https://" + a.PDS_HOSTNAME,
		"http://files.invalid",
		"https://other.invalid",
		"https://pictures.invalid/path",
	]) {
		const response = await read(
			{ ...a, MEDIA: { ...a.MEDIA, origin } },
			blob.ref.$link,
		);
		expect(response.status).toBe(503);
		expect(response.headers.get("Location")).toBeNull();
	}
});

it("edits the last picture out and never authorizes a previously issued redirect", async () => {
	const a = member(28);
	const { create, send, upload } = await publisher(a);
	const blob = await upload(),
		key = now();
	const record = await success(await create(key, blob));
	const link = (await read(a, blob.ref.$link)).headers.get("Location")!;
	const replaced = await success(
		await send("putRecord", {
			collection,
			rkey: key,
			record: { text: "removed", createdAt: post().createdAt },
			swapRecord: record.cid,
		}),
	);
	expect(replaced.cid).not.toBe(record.cid);
	expect(
		await readMemberPicture(a, new URL(link).searchParams.get("cid")!, allow),
	).toBeNull();
	expect((await snapshot(a)).refs).toEqual([]);
});

it("returns unavailable for a broken visible file entry", async () => {
	const a = member(29);
	const { create, upload } = await publisher(a);
	const blob = await upload();
	await success(await create(now(), blob));
	await change(a, "UPDATE member_file SET state='hold'");
	await error(await read(a), "MediaUnavailable");
	expect((await read(a, blob.ref.$link)).status).toBe(503);
	await expect(readMemberPicture(a, blob.ref.$link, allow)).rejects.toThrow(
		"MediaUnavailable",
	);
});

it("refuses reattachment to an incarnation claimed by collection", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const a = member(30);
	const { upload } = await publisher(a);
	const blob = await upload();
	vi.setSystemTime(Date.now() + 3 * day);
	using ledger = await mediaStore(await bindMember(a));
	const [file] = await ledger.inventory();
	expect(await ledger.claim(file!)).toBe(true);
	await error(
		await (await publisher(a)).create(now(), blob),
		"MediaUnavailable",
	);
	expect((await snapshot(a)).refs).toHaveLength(0);
});

it("keeps a concurrent publish safe from collection after inventory", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const a = member(31);
	const { upload } = await publisher(a);
	await upload();
	vi.setSystemTime(Date.now() + 3 * day);
	using ledger = await mediaStore(await bindMember(a));
	const [file] = await ledger.inventory();
	const current = await publisher(a);
	await success(await current.create(now(), await current.upload()));
	// Even a stale due time must not override a live reference.
	await change(a, "UPDATE member_file SET due=0");
	expect(await ledger.claim(file!)).toBe(false);
	expect((await snapshot(a)).files[0]!.state).toBe("ready");
});

it("records exactly the visible picture CIDs in the committed firehose row", async () => {
	const a = member(44);
	const { create, remove, upload } = await publisher(a);
	const key = now(),
		blob = await upload();
	const first = await success(await create(key, blob, blob));
	const last = await success(await remove(key));
	const log = await runInDurableObject(account(a), async (_, ctx) => {
		const events = await new Sequencer(ctx.storage.sql).getEventsSince(0);
		return events.map(({ event }) => JSON.parse(JSON.stringify(event)));
	});
	expect(log).toMatchObject([
		{
			repo: a.DID,
			commit: { $link: first.commit.cid },
			rev: first.commit.rev,
			since: null,
			blobs: [blob.ref],
			ops: [
				{
					path: collection + "/" + key,
					action: "create",
					cid: { $link: first.cid },
				},
			],
		},
		{
			repo: a.DID,
			commit: { $link: last.commit.cid },
			rev: last.commit.rev,
			since: first.commit.rev,
			blobs: [],
			ops: [
				{
					path: collection + "/" + key,
					action: "delete",
					prev: { $link: first.cid },
					cid: null,
				},
			],
		},
	]);
});

it("keeps pictures readable, publishable and editable below usage without a restart", async () => {
	const a = member(47);
	const { create, upload, send } = await publisher(a);
	const first = await upload();
	const next = await upload(second, "next");
	const rkey = now();
	await success(await create(rkey, first));
	a.MEDIA.limits.maxBytes = 1;
	a.MEDIA.limits.maxObjects = 1;
	expect((await read(a, first.ref.$link)).status).toBe(307);
	expect(await readMemberPicture(a, first.ref.$link, allow)).toMatchObject({
		bytes: png,
	});
	await success(await create(now(), next));
	await success(
		await send("putRecord", {
			collection,
			rkey,
			record: { ...post(first), text: "edited" },
		}),
	);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	expect(await (await read(a)).json()).toEqual({
		cids: [first.ref.$link, next.ref.$link].sort(),
	});
	expect((await snapshot(a)).files).toHaveLength(2);
});

it("keeps a public file after lowering the quota and restarting", async () => {
	const a = member(45);
	const { create, upload } = await publisher(a);
	const blob = await upload();
	await success(await create(now(), blob));
	await runInDurableObject(account(a), async (_, ctx) => {
		ctx.storage.kv.put("lower", true);
	});
	await evictDurableObject(account(a));
	a.MEDIA.limits.maxBytes = 1;
	expect(await readMemberPicture(a, blob.ref.$link, allow)).toMatchObject({
		bytes: png,
	});
	expect((await read(a, blob.ref.$link)).status).toBe(307);
});

it("keeps the same head on an unconditional put retry and absent delete", async () => {
	const a = member(46);
	const { upload, send, remove } = await publisher(a);
	const record = post(await upload()),
		rkey = now();
	const body = { record, collection, rkey };
	const created = await success(await send("putRecord", body));
	const before = await snapshot(a);
	const repeated = await success(await send("putRecord", body));
	expect(repeated.commit).toEqual(created.commit);
	await success(await remove(now()));
	expect(await snapshot(a)).toEqual(before);
});

// Dedicated objects so eviction, retirement and deliberate SQL changes cannot
// influence other members in this shared workerd instance.
function pauseMember(i: number, bucket = env.BLOBS!) {
	return mediaMember(rows[i % 6]!, bucket, 26 + Math.floor(i / 6));
}

async function published(i: number) {
	const io = observe();
	const a = pauseMember(i, io.storage);
	const client = await publisher(a);
	const blob = await client.upload();
	const { commit } = await success(await client.create(now(), blob));
	const expected = {
		id: a.MEMBER.id,
		did: a.DID,
		publicKey: a.SIGNING_KEY_PUBLIC,
		keyGeneration: a.MEMBER.keyGeneration,
		head: commit.cid,
		rev: commit.rev,
	};
	return { a, io, client, blob, cid: blob.ref.$link, expected };
}

function activity(
	a: MemberEnv,
	method: "deactivateAccount" | "activateAccount",
) {
	return fetchMember(
		new Request(
			"https://" + a.PDS_HOSTNAME + "/xrpc/com.atproto.server." + method,
			{
				method: "POST",
				headers: { Authorization: "Bearer " + a.AUTH_TOKEN },
			},
		),
		a,
		createExecutionContext(),
	);
}

async function refusedResume(a: MemberEnv, code = "MediaSealRequired") {
	using repo = await account(a).repo();
	await expect(Promise.resolve(repo.activateAccount())).rejects.toThrow(code);
	const response = await activity(a, "activateAccount");
	expect(response.status).toBe(409);
	expect(await response.json()).toEqual({ error: code });
	await expect(change(a, "UPDATE repo_state SET active=1")).rejects.toThrow(
		"MediaSealRequired",
	);
	expect(await repo.getActive()).toBe(false);
	await denied(await read(a));
}

it("resumes four pictures twice across pauses and eviction without bucket reads", async () => {
	const io = observe(),
		a = pauseMember(0, io.storage);
	const { upload, create } = await publisher(a);
	const pictures = [png, second, jpg, variant(7)];
	const blobs: BlobRef[] = [];
	for (const bytes of pictures) blobs.push(await upload(bytes, now()));
	await success(await create(now(), ...blobs));
	const before = await snapshot(a);
	const cids = blobs.map((b) => b.ref.$link);
	for (let round = 1; round <= 2; round++) {
		io.get.mockClear();
		{
			using repo = await account(a).repo();
			await repo.deactivateAccount();
			await repo.deactivateAccount();
		}
		await evictDurableObject(account(a));
		using repo = await account(a).repo();
		await expect(
			Promise.resolve(repo.activateAccount()),
		).resolves.toBeUndefined();
		const after = await snapshot(a);
		expect(after.head).toEqual(before.head);
		expect(after.index.generation).toBe(
			Number(before.index.generation) + 2 * round,
		);
		expect(after.index.indexedGeneration).toBe(after.index.generation);
		expect(after.refs).toEqual(before.refs);
		expect(after.files).toEqual(before.files);
		expect(await (await read(a)).json()).toEqual({ cids: [...cids].sort() });
		for (const cid of cids) expect((await read(a, cid)).status).toBe(307);
		expect(io.get).not.toHaveBeenCalled();
		for (const [n, cid] of cids.entries())
			expect((await readMemberPicture(a, cid, allow))?.bytes).toEqual(
				pictures[n],
			);
	}
	expect(io.put).toHaveBeenCalledTimes(4);
	expect(io.remove).not.toHaveBeenCalled();
});

it("pauses and resumes through the normal HTTP routes", async () => {
	const { a, cid } = await published(1);
	expect((await activity(a, "deactivateAccount")).status).toBe(200);
	await denied(await read(a, cid));
	expect((await activity(a, "activateAccount")).status).toBe(200);
	expect((await read(a, cid)).status).toBe(307);
});

it("keeps pictures, listings, writes, publication, uploads and collection off while paused", async () => {
	const { a, cid, blob, client, io } = await published(2);
	await client.upload(second, "unused");
	await change(
		a,
		"UPDATE member_stage SET expires=0; UPDATE member_file SET due=1",
	);
	using repo = await account(a).repo();
	await repo.deactivateAccount();
	const paused = await snapshot(a);
	io.get.mockClear();
	io.put.mockClear();
	await denied(await read(a, cid));
	await denied(await read(a));
	expect(await readMemberPicture(a, cid, allow)).toBeNull();
	await error(await client.create(now()), "MediaClosed");
	await error(await client.create(now(), blob), "MediaClosed");
	await error(await client.attemptUpload(jpg, "blocked"), "MediaClosed");
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	expect(io.get).not.toHaveBeenCalled();
	expect(io.put).not.toHaveBeenCalled();
	expect(io.remove).not.toHaveBeenCalled();
	expect(await snapshot(a)).toEqual(paused);
});

it.each([
	[
		"older same-head write",
		3,
		"UPDATE repo_state SET root_cid=root_cid,rev=rev; UPDATE member_media SET phase='ready',indexedGeneration=generation",
	],
	[
		"block change",
		4,
		"UPDATE blocks SET bytes=x'00' WHERE cid IN (SELECT recordCid FROM record_blob)",
	],
	["reference change", 5, "UPDATE record_blob SET declaredSize=declaredSize+1"],
	["file change", 6, "UPDATE member_file SET incarnation='replacement'"],
	["reference deletion", 7, "DELETE FROM record_blob"],
	["file deletion", 8, "DELETE FROM member_file"],
	[
		"paired generation change",
		9,
		"UPDATE member_media SET generation=generation+1,indexedGeneration=indexedGeneration+1",
	],
	["revision change", 10, "UPDATE repo_state SET rev='different'"],
	[
		"index generation change",
		11,
		"UPDATE member_media SET indexedGeneration=indexedGeneration+1",
	],
] as const)("refuses resume after a paused %s", async (_, i, sql) => {
	const { a } = await published(i);
	{
		using repo = await account(a).repo();
		await repo.deactivateAccount();
	}
	await change(a, sql);
	await evictDurableObject(account(a));
	await refusedResume(a);
});

it("requires a seal after importing the same head during a pause", async () => {
	const { a, expected } = await published(12);
	const response = await account(a).fetch(
		"https://" + a.PDS_HOSTNAME + "/xrpc/com.atproto.sync.getRepo",
	);
	const car = new Uint8Array(await response.arrayBuffer());
	using repo = await account(a).repo();
	await repo.deactivateAccount();
	await importMemberRepository(a, expected, car);
	await refusedResume(a);
	expect((await snapshot(a)).refs[0]?.visible).toBe(0);
});

it("refuses a retired writer that was paused while ready", async () => {
	const { a, expected } = await published(13);
	using repo = await account(a).repo();
	await repo.deactivateAccount();
	await retireMemberWriter(a, expected);
	await refusedResume(a, "WriterRetired");
});

it("keeps an already closed account closed through a pause", async () => {
	const { a } = await published(14);
	await change(a, "UPDATE member_media SET phase='closed'");
	using repo = await account(a).repo();
	await repo.deactivateAccount();
	await refusedResume(a);
	expect((await snapshot(a)).index.phase).toBe("closed");
});

it("ignores draft expiry during a pause and keeps the live picture", async () => {
	const { a, cid, client } = await published(15);
	const draft = await client.upload(second, "expires");
	expect((await readMemberMediaUsage(a)).activeStages).toBe(1);
	using repo = await account(a).repo();
	await repo.deactivateAccount();
	await change(a, "UPDATE member_stage SET expires=0");
	expect((await readMemberMediaUsage(a)).activeStages).toBe(0);
	await expect(
		Promise.resolve(repo.activateAccount()),
	).resolves.toBeUndefined();
	await error(await client.create(now(), draft), "MediaStageExpired");
	expect((await read(a, cid)).status).toBe(307);
});

it("enforces pause checks on older SQL activation and simultaneous head writes", async () => {
	const { a, cid } = await published(16);
	await change(a, "UPDATE repo_state SET active=0");
	await expect(
		change(a, "UPDATE repo_state SET root_cid=root_cid,active=1"),
	).rejects.toThrow("MediaSealRequired");
	await expect(
		change(a, "UPDATE repo_state SET active=1"),
	).resolves.toBeUndefined();
	expect((await read(a, cid)).status).toBe(307);
	await change(
		a,
		"UPDATE repo_state SET active=0; UPDATE member_file SET size=size+1",
	);
	await expect(change(a, "UPDATE repo_state SET active=1")).rejects.toThrow(
		"MediaSealRequired",
	);
	await expect(
		change(
			a,
			"INSERT OR REPLACE INTO repo_state SELECT id,root_cid,rev,seq,1,email,blob_index FROM repo_state",
		),
	).rejects.toThrow("MediaSealRequired");
});

it("requires a seal after reset during a pause", async () => {
	const { a } = await published(17);
	using repo = await account(a).repo();
	await repo.deactivateAccount();
	await repo.resetMigration();
	await refusedResume(a);
});

it("does not infer a pause for a new inactive destination", async () => {
	const a = pauseMember(18);
	using repo = await account(a).repo();
	expect(await repo.getActive()).toBe(false);
	await refusedResume(a);
});

it("keeps a late upload private across a pause", async () => {
	const { a, client, io, cid } = await published(24);
	using repo = await account(a).repo();
	io.put.mockImplementationOnce(async (key, body) => {
		await repo.deactivateAccount();
		return (await env.BLOBS!.put(key, body))!;
	});
	await error(await client.attemptUpload(second, "late"), "MediaClosed");
	expect(await readMemberMediaUsage(a)).toMatchObject({
		usedObjects: 2,
		activeStages: 1,
	});
	expect((await snapshot(a)).files).toContainEqual(
		expect.objectContaining({ state: "writing" }),
	);
	await expect(
		Promise.resolve(repo.activateAccount()),
	).resolves.toBeUndefined();
	expect((await read(a, cid)).status).toBe(307);
	await denied(await read(a, await pictureCid(second)));
});

it("retries a claimed deletion after the pause without touching a live file", async () => {
	const { a, client, io, cid } = await published(25);
	await client.upload(second, "unused");
	await change(
		a,
		"UPDATE member_stage SET expires=0; UPDATE member_file SET due=1",
	);
	using repo = await account(a).repo();
	io.remove.mockImplementationOnce(async (key) => {
		await repo.deactivateAccount();
		await env.BLOBS!.delete(key);
	});
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	expect(await readMemberMediaUsage(a)).toMatchObject({
		usedObjects: 2,
		pendingDeletes: 1,
	});
	await expect(
		Promise.resolve(repo.activateAccount()),
	).resolves.toBeUndefined();
	expect(await collectMemberMedia(a)).toEqual({ deleted: 1, failed: 0 });
	expect((await readMemberPicture(a, cid, allow))?.bytes).toEqual(png);
});

it("prevents a lazy first commit during an empty pause", async () => {
	const a = pauseMember(26);
	using repo = await account(a).repo();
	await repo.deactivateAccount();
	await expect(Promise.resolve(repo.getStatus())).rejects.toThrow(
		"MediaClosed",
	);
	await expect(
		Promise.resolve(repo.activateAccount()),
	).resolves.toBeUndefined();
});

it("replaces the old deactivation trigger before a ready pause", async () => {
	const a = pauseMember(27);
	await runInDurableObject(account(a), async (_, ctx) => {
		const { SqliteRepoStorage } = await import("../src/repo/storage");
		new SqliteRepoStorage(ctx.storage).initSchema();
		ctx.storage.sql
			.exec(`CREATE TRIGGER member_inactive AFTER UPDATE OF active ON repo_state
			WHEN NEW.active=0 BEGIN UPDATE member_media SET phase='closed'; END;`);
	});
	using repo = await account(a).repo();
	await repo.deactivateAccount();
	await expect(
		Promise.resolve(repo.activateAccount()),
	).resolves.toBeUndefined();
});
