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
