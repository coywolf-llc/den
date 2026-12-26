import { blocksToCarFile, readCarWithRoot } from "@atproto/repo";
import { it, expect } from "vitest";
import { env, runInDurableObject } from "./helpers";
import {
	evidenceMember,
	slots,
	destination,
} from "./fixtures/pds-worker/members";
import { memberObjectId, type MemberEnv } from "../src/index";
import { BlobStore } from "../src/repo/blobs";

function object(row: MemberEnv) {
	return row.ACCOUNT.get(memberObjectId(row, row.MEMBER.id));
}
const post = "app.bsky.feed.post";
const createdAt = "2026-12-01T00:00:00.000Z";
const source = slots(env).map(evidenceMember)[0]!;
const target = destination(source);
const img = Uint8Array.from(
	atob(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
	),
	(c) => c.charCodeAt(0),
);

it("transfers repository records into a different object, then accounts for its separate image", async () => {
	const a = object(source),
		b = object(target);
	expect(a.id.equals(b.id)).toBe(false);
	using from = await a.repo();
	using to = await b.repo();
	const store = new BlobStore(env.BLOBS!, source.DID);
	const image = await store.putBlob(img, "image/png");
	const cid = image.ref.$link;
	await store.promoteBlob(cid);
	const bytes = new Uint8Array(await (await store.getBlob(cid))!.arrayBuffer());
	expect(bytes).toEqual(img);
	const first = await from.createRecord(post, "first", {
		$type: post,
		text: "Photo",
		createdAt,
		embed: {
			$type: "app.bsky.embed.images",
			images: [{ alt: "Pixel", image }],
		},
	});
	const ref = { uri: first.uri, cid: first.cid };
	await from.createRecord(post, "next", {
		$type: post,
		text: "Reply",
		createdAt,
		reply: { root: ref, parent: ref },
	});
	const follow = "app.bsky.graph.follow";
	await from.createRecord(follow, "peer", {
		$type: follow,
		createdAt,
		subject: slots(env).map(evidenceMember)[1]!.DID,
	});
	const archive = await a.fetch(
		"https://" + source.PDS_HOSTNAME + "/xrpc/com.atproto.sync.getRepo",
	);
	expect(archive.status).toBe(200);
	const car = new Uint8Array(await archive.arrayBuffer());
	const head = await from.getStatus();
	// Simulate empty destination storage in the shared local bucket.
	await env.BLOBS!.delete([
		source.DID + "/" + cid,
		source.DID + "/staged/" + cid,
	]);
	expect(await store.getBlob(cid)).toBeNull();
	await to.deactivateAccount();
	await expect(
		Promise.resolve(to.importRepo(car.slice(0, 8))),
	).rejects.toThrow();
	expect(await to.countBlocks()).toBe(0);
	await to.importRepo(car);
	expect(await to.getStatus()).toEqual(head);
	expect(await to.countRecords()).toBe(3);
	for (const name of [post, follow]) {
		expect(await to.listRecords(name, { limit: 10 })).toEqual(
			await from.listRecords(name, { limit: 10 }),
		);
	}
	expect((await to.listMissingBlobs()).blobs).toEqual([
		{ cid, recordUri: first.uri },
	]);
	expect(await store.getBlob(cid)).toBeNull();
	// Probe whether activation itself certifies media completeness.
	await to.activateAccount();
	expect(await to.getActive()).toBe(true);
	expect((await to.listMissingBlobs()).blobs).toHaveLength(1);
	await to.deactivateAccount();
	const received = await store.putBlob(bytes, "image/png");
	expect(received).toEqual(image);
	expect((await to.trackBlob(cid, bytes.length, "image/png")).referenced).toBe(
		true,
	);
	// Simulate an interruption between metadata tracking and promotion.
	expect((await to.listMissingBlobs()).blobs).toEqual([]);
	expect(await store.getBlob(cid)).toBeNull();
	await store.promoteBlob(cid);
	expect((await to.listMissingBlobs()).blobs).toEqual([]);
	expect(
		new Uint8Array(await (await store.getBlob(cid))!.arrayBuffer()),
	).toEqual(img);
	await to.activateAccount();
	expect(await to.getActive()).toBe(true);
	await expect(Promise.resolve(to.importRepo(car))).rejects.toThrow(/exists/);
	expect(await to.getStatus()).toEqual(head);
});

it("preserves the last complete import across interrupted retries on an inactive target", async () => {
	const source = slots(env).map(evidenceMember)[1]!,
		target = destination(source);
	const a = object(source);
	using from = await a.repo();
	using to = await object(target).repo();
	await from.createRecord(post, "before", {
		$type: post,
		text: "Save",
		createdAt,
	});
	const car = new Uint8Array(
		await (
			await a.fetch(
				"https://" + source.PDS_HOSTNAME + "/xrpc/com.atproto.sync.getRepo",
			)
		).arrayBuffer(),
	);
	await to.deactivateAccount();
	await to.importRepo(car);
	const before = await to.countBlocks();
	expect(before).toBeGreaterThan(0);
	expect(await to.countRecords()).toBe(1);
	await expect(
		Promise.resolve(to.importRepo(car.slice(0, 8))),
	).rejects.toThrow();
	expect(await to.getActive()).toBe(false);
	expect(await to.countBlocks()).toBe(before);
	const saved = await from.getStatus();
	expect(await to.getStatus()).toEqual(saved);
	const { root, blocks } = await readCarWithRoot(car);
	const original = await from.getRecord(post, "before");
	const match = Array.from(blocks).find(
		([cid]) => cid.toString() === original?.cid,
	);
	expect(match).toBeDefined();
	blocks.delete(match![0]);
	const partial = await blocksToCarFile(root, blocks);
	await expect(Promise.resolve(to.importRepo(partial))).rejects.toThrow();
	expect(await to.countBlocks()).toBe(before);
	expect(await to.getStatus()).toEqual(saved);
	expect(await to.getRecord(post, "before")).toEqual(original);
	const foreign = object(slots(env).map(evidenceMember)[4]!);
	using other = await foreign.repo();
	await other.getStatus();
	const wrong = await foreign.fetch(
		"https://retiring.test/xrpc/com.atproto.sync.getRepo",
	);
	await expect(
		Promise.resolve(to.importRepo(new Uint8Array(await wrong.arrayBuffer()))),
	).rejects.toThrow(/DID mismatch/);
	expect(await to.getStatus()).toEqual(saved);
	expect(await to.countBlocks()).toBe(before);
	await from.createRecord(post, "second", {
		$type: post,
		text: "Later",
		createdAt,
	});
	const replacement = new Uint8Array(
		await (
			await a.fetch("https://west.test/xrpc/com.atproto.sync.getRepo")
		).arrayBuffer(),
	);
	await runInDurableObject(object(target), async (instance) => {
		const storage = await instance.getStorage();
		const add = storage.addCollection;
		try {
			storage.addCollection = () => {
				throw Error("Interrupted index write");
			};
			const facet = await instance.repo();
			await expect(facet.importRepo(replacement)).rejects.toThrow(
				/Interrupted index write/,
			);
		} finally {
			storage.addCollection = add;
		}
		expect((await storage.getRoot())?.toString()).toBe(saved.head);
		expect(storage.getCollections()).toEqual([post]);
	});
	expect(await to.countBlocks()).toBe(before);
	expect(await to.getRecord(post, "before")).toEqual(original);
	await to.importRepo(car);
	expect(await to.getStatus()).toEqual(saved);
	expect(await to.countRecords()).toBe(1);
	await to.importRepo(replacement);
	expect(await to.countRecords()).toBe(2);
	expect(await to.getStatus()).toEqual(await from.getStatus());
});
