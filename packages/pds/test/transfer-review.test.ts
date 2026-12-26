import { Hono } from "hono";
import { BlockMap, Repo, readCarWithRoot } from "@atproto/repo";
import { CID } from "@atproto/lex-data";
import { afterEach, expect, it, vi } from "vitest";
import type { AuthedAppEnv } from "../src/types";
import { listMissingBlobs, uploadBlob } from "../src/xrpc/repo";
import { checkAccountStatus } from "../src/xrpc/server";
import { BlobStore } from "../src/repo/blobs";
import { memberObjectId, type MemberEnv } from "../src/index";
import { env, runInDurableObject } from "./helpers";
import {
	destination,
	reviewMember,
	slots,
} from "./fixtures/pds-worker/members";

// Independent review of the transfer repairs. Every account and file here is
// synthetic. Source media stays in one local bucket and destination media in
// another, as it does between two installations.
const rows = slots(env).map(reviewMember);
const sourceBucket = env.BLOBS!;
const destinationBucket = (env as unknown as { TRANSFER_BLOBS: R2Bucket })
	.TRANSFER_BLOBS;
const post = "app.bsky.feed.post";
const createdAt = "2026-12-01T00:00:00.000Z";
const png = Uint8Array.from(
	atob(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
	),
	(c) => c.charCodeAt(0),
);

afterEach(() => {
	vi.restoreAllMocks();
});

function object(row: MemberEnv) {
	return row.ACCOUNT.get(memberObjectId(row, row.MEMBER.id));
}

async function exportRepository(row: MemberEnv): Promise<Uint8Array> {
	const response = await object(row).fetch(
		"https://" + row.PDS_HOSTNAME + "/xrpc/com.atproto.sync.getRepo",
	);
	expect(response.status).toBe(200);
	return new Uint8Array(await response.arrayBuffer());
}

// The production handlers for the destination of one synthetic account. The
// migration suite covers their authentication.
function destinationOf(row: MemberEnv, bucket: R2Bucket = destinationBucket) {
	const stub = object(destination(row));
	const app = new Hono<AuthedAppEnv>();
	app.get("/status", (c) => checkAccountStatus(c, stub));
	app.get("/missing", (c) => listMissingBlobs(c, stub));
	app.post("/upload", (c) => uploadBlob(c, stub));
	const bindings = {
		...env,
		DID: row.DID,
		BLOBS: bucket,
		SPACES_INDEX: undefined,
	};
	const request = (path: string, init?: RequestInit) =>
		app.request(path, init, bindings);
	return {
		stub,
		request,
		async status() {
			const response = await request("/status");
			expect(response.status).toBe(200);
			return response.json<{ expectedBlobs: number; active: boolean }>();
		},
		// Follow every page as the CLI does, including empty ones.
		async missing(limit = 500) {
			const cids: string[] = [];
			let pages = 0;
			let cursor: string | undefined;
			do {
				const response = await request(
					"/missing?limit=" +
						limit +
						(cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
				);
				expect(response.status).toBe(200);
				const page = await response.json<{
					verification: string;
					cursor?: string;
					blobs: { cid: string; recordUri: string }[];
				}>();
				expect(page.verification).toBe("public-cid-v1");
				expect(page.blobs.length).toBeLessThanOrEqual(16);
				cids.push(...page.blobs.map((blob) => blob.cid));
				cursor = page.cursor;
				pages++;
			} while (cursor);
			return { cids, pages };
		},
		async upload(bytes: Uint8Array, type = "image/png") {
			const response = await request("/upload", {
				method: "POST",
				headers: { "Content-Type": type },
				body: bytes,
			});
			expect(response.status).toBe(200);
			const { blob } = await response.json<{
				blob: { ref: { $link: string } };
			}>();
			return blob.ref.$link;
		},
	};
}

it("completes the media index of a repository imported by an earlier version", async () => {
	const row = rows[0]!;
	using from = await object(row).repo();
	const sourceMedia = new BlobStore(sourceBucket, row.DID);
	const typed = await sourceMedia.putBlob(png, "image/png");
	const avatarBytes = new Uint8Array([1, 2, 3]);
	const bannerBytes = new Uint8Array([4, 5, 6]);
	const avatar = (await sourceMedia.putBlob(avatarBytes, "image/png")).ref
		.$link;
	const banner = (await sourceMedia.putBlob(bannerBytes, "image/png")).ref
		.$link;
	await from.createRecord(post, "typed", {
		$type: post,
		text: "Photo",
		createdAt,
		embed: {
			$type: "app.bsky.embed.images",
			images: [{ alt: "Pixel", image: typed }],
		},
	});
	// Records written before 2023 name their images by CID string alone.
	await from.createRecord("example.fixture.profile", "self", {
		avatar: { cid: avatar, mimeType: "image/png" },
		banner: { cid: banner, mimeType: "image/png" },
	});
	await from.createRecord(post, "plain", {
		$type: post,
		text: "No media",
		createdAt,
	});
	const car = await exportRepository(row);

	const target = destinationOf(row);
	using to = await target.stub.repo();
	await to.deactivateAccount();
	await to.importRepo(car);
	const typedCid = typed.ref.$link;
	const everyCid = [typedCid, avatar, banner].sort();
	expect((await target.missing()).cids).toEqual(everyCid);

	// Put the index back to what an earlier version wrote: typed references
	// only, in a database that has just gained the marker column.
	const index = (sql: SqlStorage) => ({
		references: sql
			.exec("SELECT blobCid FROM record_blob ORDER BY blobCid")
			.toArray()
			.map((reference) => reference.blobCid),
		marker: sql.exec("SELECT blob_index FROM repo_state").one().blob_index,
	});
	const forget = (...cids: string[]) =>
		runInDurableObject(target.stub, async (instance, state) => {
			const sql = state.storage.sql;
			for (const cid of cids)
				sql.exec("DELETE FROM record_blob WHERE blobCid = ?", cid);
			// Start the updated code on a database from before the column.
			sql.exec("ALTER TABLE repo_state DROP COLUMN blob_index");
			(await instance.getStorage()).initSchema(false);
			return index(sql);
		});
	expect(await forget(avatar, banner)).toEqual({
		references: [typedCid],
		marker: 0,
	});

	// Status and verification both report the references that were left out.
	const walks = vi.spyOn(Repo.prototype, "walkRecords");
	expect((await target.status()).expectedBlobs).toBe(3);
	expect(
		await runInDurableObject(target.stub, async (_instance, state) =>
			index(state.storage.sql),
		),
	).toEqual({ references: everyCid, marker: 1 });
	// Status read the repository twice: its own record count and the index.
	expect(walks).toHaveBeenCalledTimes(2);
	// Later checks do not read it again for the index.
	expect((await target.missing()).cids).toEqual(everyCid);
	expect(walks).toHaveBeenCalledTimes(2);
	expect((await target.status()).expectedBlobs).toBe(3);
	expect(walks).toHaveBeenCalledTimes(3);

	// A resumed transfer can now deliver the older images.
	expect(await target.upload(avatarBytes)).toBe(avatar);
	expect((await target.missing()).cids).toEqual([typedCid, banner].sort());
	const destinationMedia = new BlobStore(destinationBucket, row.DID);
	expect(
		new Uint8Array(
			await (await destinationMedia.getBlob(avatar))!.arrayBuffer(),
		),
	).toEqual(avatarBytes);

	// Verification alone completes the index, also once the account is live.
	expect((await forget(banner)).references).toEqual([typedCid, avatar].sort());
	await to.activateAccount();
	expect((await target.missing()).cids).toEqual([typedCid, banner].sort());
	expect((await target.status()).active).toBe(true);
	expect(
		await runInDurableObject(target.stub, async (_instance, state) =>
			index(state.storage.sql),
		),
	).toEqual({ references: everyCid, marker: 1 });
});

it("keeps the media index of an account that never imported empty", async () => {
	const row = rows[5]!;
	const stub = object(row);
	using repo = await stub.repo();
	const media = new BlobStore(sourceBucket, row.DID);
	const image = await media.putBlob(png, "image/png");
	await repo.createRecord(post, "native", {
		$type: post,
		text: "Photo",
		createdAt,
		embed: {
			$type: "app.bsky.embed.images",
			images: [{ alt: "Pixel", image }],
		},
	});
	expect(await repo.countExpectedBlobs()).toBe(0);
	expect((await repo.listReferencedBlobs(16)).blobs).toEqual([]);
	await runInDurableObject(stub, async (_instance, state) => {
		expect(
			state.storage.sql.exec("SELECT blob_index FROM repo_state").one()
				.blob_index,
		).toBe(1);
	});
});

it("does not mark the index complete for a repository that changed meanwhile", async () => {
	const stub = object(rows[5]!);
	await runInDurableObject(stub, async (instance, state) => {
		const sql = state.storage.sql;
		const storage = await instance.getStorage();
		sql.exec("UPDATE repo_state SET blob_index = 0");
		const other = CID.parse(
			"bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku",
		);
		expect(
			storage.completeBlobIndex(
				other,
				new Map([["at://stale.test/example/1", ["stale"]]]),
			),
		).toBe(false);
		expect(storage.hasCurrentBlobIndex()).toBe(false);
		expect(sql.exec("SELECT 1 FROM record_blob").toArray()).toEqual([]);
		expect(storage.completeBlobIndex(await storage.getRoot(), new Map())).toBe(
			true,
		);
		expect(storage.hasCurrentBlobIndex()).toBe(true);
	});
});

it("validates and stores an archive without copying its block index", async () => {
	const row = rows[1]!;
	using from = await object(row).repo();
	// More than 25 blocks, so the archive reader yields while it parses.
	for (let i = 0; i < 40; i++)
		await from.createRecord(post, "post" + i, {
			$type: post,
			text: "Entry " + i,
			createdAt,
		});
	const car = await exportRepository(row);
	const head = await from.getStatus();
	const target = destinationOf(row);
	using to = await target.stub.repo();
	await to.deactivateAccount();

	// Each of these parses every block's CID. One copy into the staging store
	// and one pass for the inserts made a 22 MiB archive of 76,000 blocks cost
	// about 0.8 s more on the review machine, with a second index in memory.
	const iterate = vi.spyOn(BlockMap.prototype, Symbol.iterator);
	const copy = vi.spyOn(BlockMap.prototype, "addMap");
	await runInDurableObject(target.stub, async (instance) => {
		await (await instance.repo()).importRepo(car);
	});
	expect(iterate).not.toHaveBeenCalled();
	expect(copy).not.toHaveBeenCalled();
	vi.restoreAllMocks();

	// The stored repository is complete and matches the source.
	expect(await to.getStatus()).toEqual(head);
	expect(await to.countRecords()).toBe(40);
	expect(await to.listRecords(post, { limit: 100 })).toEqual(
		await from.listRecords(post, { limit: 100 }),
	);
	const stored = await readCarWithRoot(
		await exportRepository(destination(row)),
	);
	const sent = await readCarWithRoot(car);
	expect(stored.root.toString()).toBe(sent.root.toString());
	expect(stored.blocks.equals(sent.blocks)).toBe(true);
	expect(sent.blocks.size).toBeGreaterThan(40);
});

// A bucket that fails every read, and one whose first object stops partway.
// Each fails on a later turn, as storage does, and without erroring a stream:
// the local runtime reports any errored stream as an unhandled rejection.
const later = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const unavailableBucket = {
	async get() {
		await later();
		throw new Error("Storage unavailable");
	},
} as unknown as R2Bucket;
const interruptedBucket = {
	async get() {
		return {
			body: {
				async pipeTo(destination: WritableStream<Uint8Array>) {
					const writer = destination.getWriter();
					await writer.write(new Uint8Array([1, 2, 3]));
					await later();
					throw new Error("Read interrupted");
				},
			},
		};
	},
} as unknown as R2Bucket;

it("counts media only when the destination's own public copy has the referenced content", async () => {
	const row = rows[2]!;
	using from = await object(row).repo();
	const sourceMedia = new BlobStore(sourceBucket, row.DID);
	const destinationMedia = new BlobStore(destinationBucket, row.DID);
	const publicKey = (cid: string) => row.DID + "/" + cid;

	// Twenty distinct files: more than one verification request can read.
	const files = new Map<string, Uint8Array>();
	const typed = [];
	for (let i = 0; i < 18; i++) {
		const bytes = new Uint8Array([i, 200 - i, 7, 7]);
		const ref = await sourceMedia.putBlob(bytes, "image/png");
		files.set(ref.ref.$link, bytes);
		typed.push(ref);
	}
	const legacy = [];
	for (let i = 0; i < 2; i++) {
		const bytes = new Uint8Array([i, 9, 9]);
		const cid = (await sourceMedia.putBlob(bytes, "image/png")).ref.$link;
		files.set(cid, bytes);
		legacy.push({ cid, mimeType: "image/png" });
	}
	// The source keeps every file public for the whole test.
	await sourceMedia.promoteBlobs([...files.keys()]);
	const gallery = "example.fixture.gallery";
	for (let i = 0; i < 6; i++)
		await from.createRecord(gallery, "page" + i, {
			images: typed.slice(i * 3, i * 3 + 3),
		});
	// Three more records share one file with the first page.
	for (const name of ["again", "repost", "cover"])
		await from.createRecord(gallery, name, { images: [typed[0]] });
	await from.createRecord(gallery, "older", { images: legacy });
	const car = await exportRepository(row);

	const target = destinationOf(row);
	using to = await target.stub.repo();
	await to.deactivateAccount();
	await to.importRepo(car);
	const all = [...files.keys()].sort();
	expect(all).toHaveLength(20);
	expect((await target.status()).expectedBlobs).toBe(20);

	// Nothing has reached the destination. The source's public copies of the
	// same account and content IDs do not count.
	for (const cid of all) expect(await sourceMedia.getBlob(cid)).not.toBeNull();
	const first = await target.missing();
	expect(first.cids).toEqual(all);
	expect(first.pages).toBe(2);
	const shared = await (
		await target.request("/missing?limit=1")
	).json<{
		blobs: { cid: string; recordUri: string }[];
		cursor?: string;
	}>();
	expect(shared.blobs).toHaveLength(1);
	expect(shared.cursor).toBe(all[0]);

	// A check that reads no media, as the CLI sends before it changes anything.
	const probe = await destinationOf(row, unavailableBucket).request(
		"/missing?limit=1&cursor=~",
	);
	expect(probe.status).toBe(200);
	expect(await probe.json()).toEqual({
		blobs: [],
		verification: "public-cid-v1",
	});

	// A storage failure or an interrupted read is an error, never a count.
	for (const bucket of [unavailableBucket, interruptedBucket]) {
		const failed = await destinationOf(row, bucket).request("/missing");
		expect(failed.status).toBe(500);
	}

	// A staged upload, another account's copy and an unreferenced upload
	// leave every file outstanding.
	await destinationMedia.putBlob(files.get(all[0]!)!, "image/png");
	const neighbor = new BlobStore(destinationBucket, rows[3]!.DID);
	await neighbor.putBlob(files.get(all[1]!)!, "image/png");
	await neighbor.promoteBlob(all[1]!);
	const unrelated = await target.upload(new Uint8Array([42, 42]));
	expect(await destinationMedia.getBlob(unrelated)).toBeNull();
	expect((await target.missing()).cids).toEqual(all);

	// Deliver the first sixteen through the upload handler. The first page is
	// now empty and still leads to the four that remain.
	for (const cid of all.slice(0, 16))
		expect(await target.upload(files.get(cid)!)).toBe(cid);
	const partial = await target.missing();
	expect(partial.cids).toEqual(all.slice(16));
	expect(partial.pages).toBe(2);
	const emptyPage = await (
		await target.request("/missing")
	).json<{
		blobs: unknown[];
		cursor?: string;
	}>();
	expect(emptyPage.blobs).toEqual([]);
	expect(emptyPage.cursor).toBe(all[15]);
	for (const cid of all.slice(16)) await target.upload(files.get(cid)!);
	expect((await target.missing()).cids).toEqual([]);

	// Wrong bytes and a deleted file are outstanding again. A retry repairs
	// that file and writes no other.
	const damaged = all[3]!;
	const deleted = all[17]!;
	const untouched = all.filter((cid) => cid !== damaged && cid !== deleted);
	const versions = async () =>
		Promise.all(
			untouched.map(
				async (cid) => (await destinationBucket.head(publicKey(cid)))!.version,
			),
		);
	const before = await versions();
	expect(new Set(before).size).toBe(untouched.length);
	await destinationBucket.put(publicKey(damaged), new Uint8Array([0, 0, 0, 0]));
	await destinationBucket.delete(publicKey(deleted));
	expect((await target.missing()).cids).toEqual([damaged, deleted].sort());
	const wrong = (await destinationBucket.head(publicKey(damaged)))!.version;
	await target.upload(files.get(damaged)!);
	expect((await destinationBucket.head(publicKey(damaged)))!.version).not.toBe(
		wrong,
	);
	expect((await target.missing()).cids).toEqual([deleted]);
	await target.upload(files.get(deleted)!);
	expect((await target.missing()).cids).toEqual([]);
	expect(await versions()).toEqual(before);
	for (const cid of all)
		expect(
			new Uint8Array(
				await (await destinationMedia.getBlob(cid))!.arrayBuffer(),
			),
		).toEqual(files.get(cid));

	// Activation is a separate step and does not change what is verified.
	await to.activateAccount();
	await destinationBucket.delete(publicKey(deleted));
	expect((await target.missing()).cids).toEqual([deleted]);
	expect((await target.status()).active).toBe(true);
});

it("replaces blocks, head, collections and media references together or not at all", async () => {
	const row = rows[3]!;
	using from = await object(row).repo();
	const media = new BlobStore(sourceBucket, row.DID);
	const album = "example.fixture.album";
	const profile = "example.fixture.profile";
	const first = await media.putBlob(new Uint8Array([10, 1]), "image/png");
	const second = await media.putBlob(new Uint8Array([10, 2]), "image/png");
	const avatar = (await media.putBlob(new Uint8Array([10, 3]), "image/png")).ref
		.$link;
	await from.createRecord(album, "holiday", { images: [first] });
	await from.createRecord(profile, "self", {
		avatar: { cid: avatar, mimeType: "image/png" },
	});
	const earlier = await exportRepository(row);
	const earlierHead = await from.getStatus();
	const earlierAlbum = await from.getRecord(album, "holiday");

	// The later archive drops a collection and one file and adds another.
	await from.deleteRecord(album, "holiday");
	await from.createRecord(post, "new", {
		$type: post,
		text: "Photo",
		createdAt,
		embed: {
			$type: "app.bsky.embed.images",
			images: [{ alt: "Pixel", image: second }],
		},
	});
	const later = await exportRepository(row);
	const laterHead = await from.getStatus();

	const target = destinationOf(row);
	using to = await target.stub.repo();
	await to.deactivateAccount();
	await to.importRepo(earlier);
	await to.trackBlob(first.ref.$link, 2, "image/png");
	const state = async () => ({
		head: await to.getStatus(),
		active: await to.getActive(),
		blocks: await to.countBlocks(),
		records: await to.countRecords(),
		collections: (await to.describeRepo()).collections,
		references: (await to.listReferencedBlobs(16)).blobs,
		uploadsTracked: await to.countImportedBlobs(),
		album: await to.getRecord(album, "holiday"),
	});
	const before = await state();
	expect(before).toMatchObject({
		head: earlierHead,
		active: false,
		records: 2,
		collections: [album, profile],
		uploadsTracked: 1,
		album: earlierAlbum,
	});
	expect(before.references.map((reference) => reference.cid)).toEqual(
		[first.ref.$link, avatar].sort(),
	);

	// Interrupt the replacement at its media references, and again after its
	// last write. Each time every earlier write of the attempt is undone.
	await runInDurableObject(target.stub, async (instance) => {
		const storage = await instance.getStorage();
		const facet = await instance.repo();
		const addRecordBlobs = storage.addRecordBlobs;
		storage.addRecordBlobs = () => {
			throw new Error("Interrupted reference write");
		};
		try {
			await expect(facet.importRepo(later)).rejects.toThrow(
				"Interrupted reference write",
			);
		} finally {
			storage.addRecordBlobs = addRecordBlobs;
		}
		const inner = storage as unknown as { durable: DurableObjectStorage };
		const durable = inner.durable;
		inner.durable = {
			sql: durable.sql,
			transactionSync: (work: () => void) =>
				durable.transactionSync(() => {
					work();
					throw new Error("Interrupted commit");
				}),
		} as unknown as DurableObjectStorage;
		try {
			await expect(facet.importRepo(later)).rejects.toThrow(
				"Interrupted commit",
			);
		} finally {
			inner.durable = durable;
		}
	});
	expect(await state()).toEqual(before);

	// A complete replacement leaves nothing of the earlier archive behind.
	await to.importRepo(later);
	const after = await state();
	expect(after).toMatchObject({
		head: laterHead,
		active: false,
		blocks: (await readCarWithRoot(later)).blocks.size,
		records: 2,
		collections: [post, profile].sort(),
		album: null,
		// Replacing a repository is not a reset: upload records are kept.
		uploadsTracked: 1,
	});
	expect(after.references.map((reference) => reference.cid)).toEqual(
		[second.ref.$link, avatar].sort(),
	);
	expect(await to.listRecords(post, { limit: 10 })).toEqual(
		await from.listRecords(post, { limit: 10 }),
	);
	// An upload for the dropped file is no longer promoted to public.
	expect((await to.trackBlob(first.ref.$link, 2, "image/png")).referenced).toBe(
		false,
	);

	// Clearing the destination stays a separate, explicit operation.
	expect(await to.resetMigration()).toEqual({
		blocksDeleted: after.blocks,
		blobsCleared: 1,
	});
	expect(await to.countBlocks()).toBe(0);
	expect((await to.listReferencedBlobs(16)).blobs).toEqual([]);
	await to.importRepo(earlier);
	expect(await to.getStatus()).toEqual(earlierHead);
});

it("keeps one consistent repository while imports, reads and activation overlap", async () => {
	const row = rows[4]!;
	using from = await object(row).repo();
	const write = async (start: number, end: number) => {
		for (let i = start; i < end; i++)
			await from.createRecord(post, "post" + String(i).padStart(3, "0"), {
				$type: post,
				text: "Entry " + i,
				createdAt,
			});
	};
	await write(0, 40);
	const small = await exportRepository(row);
	const smallHead = await from.getStatus();
	const smallList = await from.listRecords(post, { limit: 100 });
	await write(40, 120);
	const large = await exportRepository(row);
	const largeHead = await from.getStatus();
	const largeList = await from.listRecords(post, { limit: 100 });
	expect(smallList.records).toHaveLength(40);
	expect(largeList.records).toHaveLength(100);

	const target = destinationOf(row);
	using to = await target.stub.repo();
	await to.deactivateAccount();
	await to.importRepo(small);

	// The archive reader yields while it parses, so these reads run during
	// the replacement. Each sees the whole earlier or the whole later
	// repository. Activation and the second import wait their turn.
	const settle = (calls: unknown[]) =>
		Promise.allSettled(calls.map((call) => Promise.resolve(call)));
	const [replace, status, count, list, describe, activate, again, statusLate] =
		await settle([
			to.importRepo(large),
			to.getStatus(),
			to.countRecords(),
			to.listRecords(post, { limit: 100 }),
			to.describeRepo(),
			to.activateAccount(),
			to.importRepo(small),
			to.getStatus(),
		]);
	expect(replace).toMatchObject({ status: "fulfilled" });
	expect(activate).toMatchObject({ status: "fulfilled" });
	expect(again).toMatchObject({ status: "rejected" });
	expect(String((again as PromiseRejectedResult).reason)).toMatch(/exists/);
	const value = (result: PromiseSettledResult<unknown>) => {
		expect(result.status).toBe("fulfilled");
		return (result as PromiseFulfilledResult<unknown>).value;
	};
	expect([smallHead, largeHead]).toContainEqual(value(status));
	expect([smallHead, largeHead]).toContainEqual(value(statusLate));
	expect([40, 120]).toContain(value(count));
	expect([smallList, largeList]).toContainEqual(value(list));
	expect(value(describe)).toMatchObject({ collections: [post] });
	expect(await to.getActive()).toBe(true);
	expect(await to.getStatus()).toEqual(largeHead);
	expect(await to.countRecords()).toBe(120);
	expect(await to.listRecords(post, { limit: 100 })).toEqual(largeList);

	// An active repository is refused before and after a deactivation that is
	// queued between two imports. Only the import that follows it applies.
	const [refused, deactivate, applied, reactivate, refusedAgain] = await settle(
		[
			to.importRepo(small),
			to.deactivateAccount(),
			to.importRepo(small),
			to.activateAccount(),
			to.importRepo(large),
		],
	);
	expect(
		[refused, deactivate, applied, reactivate, refusedAgain].map(
			(result) => result!.status,
		),
	).toEqual(["rejected", "fulfilled", "fulfilled", "fulfilled", "rejected"]);
	expect(await to.getActive()).toBe(true);
	expect(await to.getStatus()).toEqual(smallHead);
	expect(await to.countRecords()).toBe(40);
	expect(await to.listRecords(post, { limit: 100 })).toEqual(smallList);

	// Two replacements sent together apply in order. The last one is stored
	// whole, with none of the other's blocks.
	await to.deactivateAccount();
	const both = await settle([to.importRepo(large), to.importRepo(small)]);
	expect(both.map((result) => result.status)).toEqual([
		"fulfilled",
		"fulfilled",
	]);
	expect(await to.getStatus()).toEqual(smallHead);
	expect(await to.countBlocks()).toBe(
		(await readCarWithRoot(small)).blocks.size,
	);
	expect(await to.countRecords()).toBe(40);

	// The storage transaction checks activation itself, so a replacement that
	// reached it after an activation would still change nothing.
	await to.activateAccount();
	const replacement = await readCarWithRoot(large);
	await runInDurableObject(target.stub, async (instance) => {
		const storage = await instance.getStorage();
		expect(() =>
			storage.replaceRepository(
				replacement.blocks,
				replacement.root,
				largeHead.rev,
				new Set([post]),
				new Map(),
			),
		).toThrow(/exists/);
	});
	expect(await to.getStatus()).toEqual(smallHead);
	expect(await to.countRecords()).toBe(40);
});
