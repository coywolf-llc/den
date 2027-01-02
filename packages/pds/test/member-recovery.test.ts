import { createExecutionContext, evictDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import {
	blocksToCarFile,
	MemoryBlockstore,
	Repo,
	WriteOpAction,
	readCarWithRoot,
} from "@atproto/repo";
import { jsonToLex } from "@atproto/lex-json";
import { now } from "@atcute/tid";
import { getSigningKeypair } from "../src/service-auth";
import { pictureCid } from "../src/member-media-storage";
import {
	collectMemberMedia,
	fetchMember,
	importMemberRepository,
	readMemberMediaUsage,
	readMemberPicture,
	readMemberRecovery,
	restoreMemberPicture,
	retireMemberWriter,
	verifyMemberRecovery,
	type MemberEnv,
	type ManifestEntry,
	type MemberSnapshot,
} from "../src/index";
import { account, approval, identity } from "./member-approval";
import { env, runInDurableObject } from "./helpers";
import { mediaMember, plainMember, slots } from "./fixtures/pds-worker/members";
import { observe, png, jpg, second } from "./member-pictures";

const rows = slots(env);
const member = (i: number, bucket = env.BLOBS!) =>
	mediaMember(rows[i % 6]!, bucket, 18 + Math.floor(i / 6));
const collection = "app.bsky.feed.post";
const allow = async () => true;

function snapshot(row: MemberEnv, head: string, rev: string): MemberSnapshot {
	return {
		id: row.MEMBER.id,
		did: row.DID,
		publicKey: row.SIGNING_KEY_PUBLIC,
		keyGeneration: row.MEMBER.keyGeneration,
		head,
		rev,
	};
}
async function image(bytes: Uint8Array = png) {
	return {
		$type: "blob",
		ref: { $link: await pictureCid(bytes) },
		mimeType: bytes[0] === 255 ? "image/jpeg" : "image/png",
		size: bytes.length,
	};
}
function post(blob: unknown) {
	return {
		$type: collection,
		text: "Restored",
		createdAt: "2026-12-29T12:00:00Z",
		embed: {
			$type: "app.bsky.embed.images",
			images: [{ image: blob, alt: "Picture" }],
		},
	};
}
async function archive(row: MemberEnv, records?: object[], signer = row) {
	const storage = new MemoryBlockstore();
	const writes = (records ?? [post(await image())]).map((record, i) => ({
		action: WriteOpAction.Create as const,
		collection,
		rkey: String(i).padStart(3, "0"),
		record: jsonToLex(record as Parameters<typeof jsonToLex>[0]) as Record<
			string,
			unknown
		>,
	}));
	const repo = await Repo.create(
		storage,
		row.DID,
		await getSigningKeypair(signer),
		writes,
	);
	const car = await blocksToCarFile(repo.cid, storage.blocks);
	const expected = snapshot(row, repo.cid.toString(), repo.commit.rev);
	const entries: ManifestEntry[] = [];
	for await (const { record, cid, rkey } of repo.walkRecords()) {
		const blob = JSON.parse(JSON.stringify(record)).embed?.images?.[0]?.image;
		if (blob?.ref?.$link)
			entries.push({
				cid: blob.ref.$link,
				recordUri: `at://${row.DID}/${collection}/${rkey}`,
				recordCid: cid.toString(),
				size: blob.size,
				mimeType: blob.mimeType,
			});
	}
	entries.sort((a, b) =>
		a.cid === b.cid
			? a.recordUri < b.recordUri
				? -1
				: 1
			: a.cid < b.cid
				? -1
				: 1,
	);
	return {
		car,
		expected,
		manifest: { after: null, entries, end: entries.length < 16 },
	};
}
async function start(row: MemberEnv, records?: object[]) {
	const data = await archive(row, records);
	using repo = await account(row).repo();
	await repo.deactivateAccount();
	const ticket = await importMemberRepository(row, data.expected, data.car);
	return { ...data, ticket, cid: await pictureCid(png) };
}
function change(row: MemberEnv, sql: string) {
	return runInDurableObject(account(row), async (_, ctx) => {
		ctx.storage.sql.exec(sql);
	});
}
function state(row: MemberEnv) {
	return runInDurableObject(account(row), async (_, ctx) => {
		const sql = ctx.storage.sql;
		return {
			head: sql
				.exec(
					"SELECT active,root_cid,rev,phase,generation,retired FROM repo_state JOIN member_media USING(id)",
				)
				.one(),
			refs: sql.exec("SELECT * FROM record_blob ORDER BY recordUri").toArray(),
			progress: sql.exec("SELECT * FROM member_recovery").toArray(),
			files: sql.exec("SELECT * FROM member_file ORDER BY cid").toArray(),
			blocks: sql.exec("SELECT cid FROM blocks ORDER BY cid").toArray(),
		};
	});
}

it("resumes after import, verified upload, seal and activation", async () => {
	const a = member(1);
	const { ticket, cid, manifest } = await start(a);
	await evictDurableObject(account(a));
	await expect(readMemberRecovery(a, ticket)).resolves.toMatchObject({
		entries: [{ ...manifest.entries[0], issue: null, present: false }],
	});
	await restoreMemberPicture(a, ticket, cid, png);
	await evictDurableObject(account(a));
	expect((await readMemberRecovery(a, ticket)).entries[0]?.present).toBe(true);
	expect(await verifyMemberRecovery(a, ticket, manifest)).toEqual({
		sealed: true,
		next: null,
	});
	await evictDurableObject(account(a));
	expect((await readMemberRecovery(a, ticket)).sealed).toBe(true);
	expect(await readMemberPicture(a, cid, allow)).toBeNull();
	using repo = await account(a).repo();
	await repo.activateAccount();
	await repo.activateAccount();
	expect((await state(a)).head).toMatchObject({ phase: "ready", active: 1 });
	expect((await state(a)).progress).toEqual([]);
	expect((await readMemberPicture(a, cid, allow))?.bytes).toEqual(png);
});

async function activateHTTP(row: MemberEnv) {
	return fetchMember(
		new Request(
			"https://" +
				row.PDS_HOSTNAME +
				"/xrpc/com.atproto.server.activateAccount",
			{
				method: "POST",
				headers: { Authorization: "Bearer " + row.AUTH_TOKEN },
			},
		),
		row,
		createExecutionContext(),
	);
}

it("exports four signed posts and serves the same records, head and pictures from a new object", async () => {
	const a = member(0),
		b = member(6);
	const flow = await approval(
		a,
		identity(),
		"atproto transition:generic blob:image/*",
	);
	await flow.register();
	const tokens = await flow.exchange();
	const fourth = jpg.slice();
	fourth[7] = 7;
	const manifest: ManifestEntry[] = [];
	const backup = new Map<string, Uint8Array>();
	const base = "/xrpc/com.atproto.repo.";
	for (const bytes of [png, second, jpg, fourth]) {
		const cid = await pictureCid(bytes),
			rkey = now();
		const upload = await flow.resource(
			tokens,
			base + "uploadBlob",
			{ ...a, MEDIA_APPROVAL: { cid, intent: rkey } },
			undefined,
			undefined,
			{ data: bytes, type: "image/png" },
		);
		expect(upload.status).toBe(200);
		const { blob } = await upload.json<{
			blob: { size: number; mimeType: string };
		}>();
		const res = await flow.resource(tokens, base + "createRecord", a, {
			repo: a.DID,
			collection,
			rkey,
			record: post(blob),
		});
		expect(res.status).toBe(200);
		const stored = await res.json<{ cid: string; uri: string }>();
		manifest.push({
			cid,
			recordUri: stored.uri,
			recordCid: stored.cid,
			size: bytes.length,
			mimeType: blob.mimeType,
		});
		backup.set(cid, (await readMemberPicture(a, cid, allow))!.bytes);
	}
	manifest.sort((x, y) => (x.cid < y.cid ? -1 : 1));
	using source = await account(a).repo();
	const head = await source.getStatus();
	const before = (await source.listRecords(collection, { limit: 10 })) as {
		records: unknown[];
	};
	expect(before.records).toHaveLength(4);
	const exported = await account(a).fetch(
		"https://" + a.PDS_HOSTNAME + "/xrpc/com.atproto.sync.getRepo",
	);
	expect(exported.status).toBe(200);
	const car = new Uint8Array(await exported.arrayBuffer());
	expect(await source.getStatus()).toEqual(head);
	await source.deactivateAccount();
	await retireMemberWriter(a, snapshot(a, head.head, head.rev));
	using destination = await account(b).repo();
	await destination.deactivateAccount();
	const ticket = await importMemberRepository(
		b,
		snapshot(b, head.head, head.rev),
		car,
	);
	for (const [cid, bytes] of backup)
		await restoreMemberPicture(b, ticket, cid, bytes);
	expect(
		await verifyMemberRecovery(b, ticket, {
			entries: manifest,
			after: null,
			end: true,
		}),
	).toEqual({ next: null, sealed: true });
	expect((await state(b)).refs.map((r) => r.visible)).toEqual([0, 0, 0, 0]);
	expect((await activateHTTP(b)).status).toBe(200);
	expect(await destination.getStatus()).toEqual(head);
	expect(await destination.listRecords(collection, { limit: 10 })).toEqual(
		before,
	);
	for (const [cid, bytes] of backup) {
		expect((await readMemberPicture(b, cid, allow))?.bytes).toEqual(bytes);
		expect(await readMemberPicture(a, cid, allow)).toBeNull();
	}
	const late = await flow.resource(tokens, base + "createRecord", a, {
		repo: a.DID,
		collection,
		rkey: now(),
		record: post(await image()),
	});
	expect(late.ok).toBe(false);
	expect(await source.getStatus()).toEqual(head);
});

it("refuses an open destination and the generic import even with no pictures", async () => {
	const a = member(2);
	const { car, expected } = await archive(a, []);
	await expect(importMemberRepository(a, expected, car)).rejects.toThrow(
		"AccountActive",
	);
	using repo = await account(a).repo();
	await repo.deactivateAccount();
	await expect(Promise.resolve(repo.importRepo(car))).rejects.toThrow(
		"MediaPublicationClosed",
	);
});

it("checks owner, key, signed head, revision and incoming leaves before replacing", async () => {
	const a = member(3);
	const { ticket, car, expected } = await start(a);
	const before = await state(a);
	for (const change of [
		{ id: "another" },
		{ did: member(4).DID },
		{ keyGeneration: 0 },
		{ publicKey: "wrong" },
	])
		await expect(
			importMemberRepository(a, { ...expected, ...change }, car),
		).rejects.toThrow("RecoveryOwnerMismatch");
	await expect(
		importMemberRepository(a, { ...expected, head: "wrong" }, car),
	).rejects.toThrow("RecoveryHeadMismatch");
	await expect(
		importMemberRepository(a, { ...expected, rev: "wrong" }, car),
	).rejects.toThrow("RecoveryRevisionMismatch");
	const other = await archive(a, undefined, member(4));
	await expect(
		importMemberRepository(a, other.expected, other.car),
	).rejects.toThrow("UnverifiedArchive");
	const foreign = await archive({ ...a, DID: member(4).DID });
	await expect(
		importMemberRepository(a, { ...foreign.expected, did: a.DID }, foreign.car),
	).rejects.toThrow("UnverifiedArchive");
	const { root, blocks } = await readCarWithRoot(car);
	const leaf = blocks
		.cids()
		.find((c) => String(c) === before.refs[0]?.recordCid)!;
	blocks.delete(leaf);
	await expect(
		importMemberRepository(a, expected, await blocksToCarFile(root, blocks)),
	).rejects.toThrow("UnverifiedArchive");
	const corrupt = car.slice();
	corrupt[corrupt.length - 1] = corrupt.at(-1)! ^ 1;
	await expect(importMemberRepository(a, expected, corrupt)).rejects.toThrow(
		"InvalidArchive",
	);
	expect(await state(a)).toEqual(before);
	expect((await readMemberRecovery(a, ticket)).entries).toHaveLength(1);
});

it("rolls back an interruption after replacing the blocks and references", async () => {
	const a = member(4);
	const { ticket, cid, manifest } = await start(a);
	await restoreMemberPicture(a, ticket, cid, png);
	await verifyMemberRecovery(a, ticket, manifest);
	const before = await state(a);
	const replacement = await archive(a, [post(await image(jpg))]);
	await change(
		a,
		"CREATE TRIGGER fail_import BEFORE INSERT ON member_recovery BEGIN SELECT RAISE(ABORT,'interrupted'); END",
	);
	await expect(
		importMemberRepository(a, replacement.expected, replacement.car),
	).rejects.toThrow("interrupted");
	expect(await state(a)).toEqual(before);
	await change(a, "DROP TRIGGER fail_import");
	expect(
		(await importMemberRepository(a, replacement.expected, replacement.car))
			.head,
	).toBe(replacement.expected.head);
});

it("cannot seal a missing picture using old markers or upload tracking", async () => {
	const a = member(5);
	const { ticket, cid, manifest } = await start(a);
	using repo = await account(a).repo();
	await repo.trackBlob(cid, png.length, "image/png");
	await change(a, "UPDATE repo_state SET blob_index=99");
	await expect(verifyMemberRecovery(a, ticket, manifest)).rejects.toThrow(
		"MissingPicture",
	);
	expect((await state(a)).head.phase).toBe("closed");
	expect((await readMemberRecovery(a, ticket)).entries[0]?.present).toBe(false);
});

it("refuses premature direct activation", async () => {
	const a = member(7);
	const { ticket, cid } = await start(a);
	await restoreMemberPicture(a, ticket, cid, png);
	using repo = await account(a).repo();
	await expect(Promise.resolve(repo.activateAccount())).rejects.toThrow(
		"MediaSealRequired",
	);
	expect(await repo.getActive()).toBe(false);
	await expect(change(a, "UPDATE repo_state SET active=1")).rejects.toThrow(
		"MediaSealRequired",
	);
});

it("refuses premature HTTP activation", async () => {
	const a = member(8);
	await start(a);
	const res = await activateHTTP(a);
	expect(res.status).toBe(409);
	expect(await res.json()).toEqual({ error: "MediaSealRequired" });
	expect((await state(a)).head.active).toBe(0);
});

it("refuses wrong bytes under the expected name before writing", async () => {
	const { storage, put } = observe(),
		a = member(9, storage);
	const { ticket } = await start(a, [post(await image(jpg))]);
	const cid = await pictureCid(jpg);
	const wrong = jpg.slice();
	wrong[7] = 7;
	await expect(restoreMemberPicture(a, ticket, cid, wrong)).rejects.toThrow(
		"PictureCidMismatch",
	);
	expect(put).not.toHaveBeenCalled();
});

it("refuses an unexpected CID without reserving it", async () => {
	const a = member(10);
	const { ticket } = await start(a);
	await expect(
		restoreMemberPicture(a, ticket, await pictureCid(jpg), jpg),
	).rejects.toThrow("UnexpectedPicture");
	expect((await readMemberMediaUsage(a)).usedObjects).toBe(0);
});

it("reports the right bytes with a wrong declared size", async () => {
	const a = member(11);
	const { ticket, cid } = await start(a, [
		post({ ...(await image()), size: png.length + 1 }),
	]);
	await expect(restoreMemberPicture(a, ticket, cid, png)).rejects.toThrow(
		"PictureSizeMismatch",
	);
	expect((await readMemberRecovery(a, ticket)).entries[0]).toMatchObject({
		cid,
		present: false,
		issue: "PictureSizeMismatch",
	});
});

it("retries a lost PUT and an interrupted read without charging twice", async () => {
	const { storage, get, put } = observe(),
		a = member(12, storage);
	const { ticket, cid } = await start(a);
	put.mockRejectedValueOnce(new Error("lost PUT"));
	await expect(restoreMemberPicture(a, ticket, cid, png)).rejects.toThrow(
		"lost PUT",
	);
	expect((await readMemberRecovery(a, ticket)).entries[0]?.present).toBe(false);
	await evictDurableObject(account(a));
	get.mockRejectedValueOnce(new Error("lost read"));
	await expect(restoreMemberPicture(a, ticket, cid, png)).rejects.toThrow(
		"RecoveryReadFailed",
	);
	expect((await readMemberRecovery(a, ticket)).entries[0]?.present).toBe(false);
	await restoreMemberPicture(a, ticket, cid, png);
	await restoreMemberPicture(a, ticket, cid, png);
	expect(await readMemberMediaUsage(a)).toMatchObject({
		usedObjects: 1,
		usedBytes: png.length,
		activeStages: 0,
	});
});

it("repairs corrupt destination bytes and rechecks before sealing", async () => {
	const { storage, get, put } = observe(),
		a = member(13, storage);
	const { ticket, cid, manifest } = await start(a);
	const wrong = png.slice();
	wrong[wrong.length - 1] = 1;
	put.mockImplementationOnce(
		async (key) => (await env.BLOBS!.put(key, wrong))!,
	);
	await expect(restoreMemberPicture(a, ticket, cid, png)).rejects.toThrow(
		"RecoveryReadFailed",
	);
	expect((await readMemberRecovery(a, ticket)).entries[0]?.present).toBe(false);
	await restoreMemberPicture(a, ticket, cid, png);
	await env.BLOBS!.put(get.mock.calls[0]![0], wrong);
	await expect(verifyMemberRecovery(a, ticket, manifest)).rejects.toThrow(
		"RecoveryReadFailed",
	);
	expect((await readMemberRecovery(a, ticket)).entries[0]?.present).toBe(false);
	await restoreMemberPicture(a, ticket, cid, png);
	get.mockResolvedValueOnce(null);
	await expect(verifyMemberRecovery(a, ticket, manifest)).rejects.toThrow(
		"MissingPicture",
	);
	expect((await state(a)).head.phase).toBe("closed");
	await restoreMemberPicture(a, ticket, cid, png);
	expect((await verifyMemberRecovery(a, ticket, manifest)).sealed).toBe(true);
});

it("restores and counts above lowered byte and object limits", async () => {
	const a = member(14);
	a.MEDIA.limits.maxBytes = 1;
	a.MEDIA.limits.maxObjects = 1;
	const { ticket, manifest } = await start(a, [
		post(await image()),
		post(await image(second)),
	]);
	for (const bytes of [png, second])
		await expect(
			restoreMemberPicture(a, ticket, await pictureCid(bytes), bytes),
		).resolves.toMatchObject({ size: bytes.length });
	expect(await readMemberMediaUsage(a)).toMatchObject({
		usedObjects: 2,
		usedBytes: png.length + second.length,
	});
	expect((await verifyMemberRecovery(a, ticket, manifest)).sealed).toBe(true);
});

it("names every unsupported format, video, oversized image and unknown field by record", async () => {
	const a = member(15),
		blob = await image();
	const records = [
		post({ ...blob, mimeType: "image/gif" }),
		post({ ...blob, size: 1_000_001 }),
		{
			$type: collection,
			embed: {
				$type: "app.bsky.embed.video",
				video: { ...blob, mimeType: "video/mp4" },
			},
		},
		{ $type: collection, custom: { nested: blob } },
	];
	const { ticket, cid, manifest } = await start(a, records);
	const page = await readMemberRecovery(a, ticket);
	expect(
		page.entries.map((entry) => [entry.recordUri, entry.cid, entry.issue]),
	).toEqual(
		[
			"UnsupportedFormat",
			"PictureTooLarge",
			"UnsupportedVideo",
			"UnsupportedField",
		].map((issue, i) => [`at://${a.DID}/${collection}/00${i}`, cid, issue]),
	);
	await expect(verifyMemberRecovery(a, ticket, manifest)).rejects.toThrow(
		"UnsupportedPicture",
	);
	expect((await state(a)).head.phase).toBe("closed");
});

it("retains legacy references in a bounded diagnostic page", async () => {
	const a = member(16);
	const cid = await pictureCid(png);
	const { ticket } = await start(
		a,
		Array.from({ length: 17 }, () => post({ cid, mimeType: "image/png" })),
	);
	const first = await readMemberRecovery(a, ticket);
	expect(first.entries).toHaveLength(16);
	expect(
		first.entries.every(
			(r) => r.cid === cid && r.issue === "LegacyBlob" && r.size === null,
		),
	).toBe(true);
	expect(first.end).toBe(false);
	const last = await readMemberRecovery(a, ticket, first.next);
	expect(last.entries).toHaveLength(1);
	expect(last.entries[0]).toMatchObject({
		cid,
		issue: "LegacyBlob",
		recordUri: `at://${a.DID}/${collection}/016`,
	});
	expect(last.end).toBe(true);
});

it("reports metadata and declared type problems without altering a CID", async () => {
	const a = member(17);
	const metadata = new Uint8Array([
		...jpg.subarray(0, 2),
		255,
		225,
		0,
		6,
		69,
		120,
		105,
		102,
		...jpg.subarray(2),
	]);
	const file = await image(metadata),
		wrong = { ...(await image()), mimeType: "image/jpeg" };
	const { ticket, cid } = await start(a, [post(file), post(wrong)]);
	await expect(
		restoreMemberPicture(a, ticket, file.ref.$link, metadata),
	).rejects.toThrow("UnsupportedPicture");
	await expect(restoreMemberPicture(a, ticket, cid, png)).rejects.toThrow(
		"PictureTypeMismatch",
	);
	const { entries } = await readMemberRecovery(a, ticket);
	expect(entries.find((e) => e.cid === file.ref.$link)).toMatchObject({
		issue: "UnsupportedPicture",
		recordUri: `at://${a.DID}/${collection}/000`,
	});
	expect(entries.find((e) => e.cid === cid)?.issue).toBe("PictureTypeMismatch");
	expect((await state(a)).files).toEqual([]);
});

it("requires an exact independent manifest and explicit end even for an empty repository", async () => {
	const a = member(18);
	const { ticket, cid, manifest } = await start(a);
	await restoreMemberPicture(a, ticket, cid, png);
	const first = manifest.entries[0]!;
	for (const entries of [
		[],
		[first, first],
		...[
			{ recordCid: "wrong" },
			{ cid: "wrong" },
			{ recordUri: "wrong" },
			{ size: 1 },
			{ mimeType: "image/jpeg" },
		].map((diff) => [{ ...first, ...diff }]),
	]) {
		await expect(
			verifyMemberRecovery(a, ticket, { ...manifest, entries }),
		).rejects.toThrow("ManifestMismatch");
	}
	expect((await state(a)).head.phase).toBe("closed");
	const empty = await start(a, []);
	await expect(
		verifyMemberRecovery(a, empty.ticket, {
			after: null,
			entries: [],
			end: false,
		}),
	).rejects.toThrow("ManifestMismatch");
	expect(
		(await verifyMemberRecovery(a, empty.ticket, empty.manifest)).sealed,
	).toBe(true);
});

it("requires confirmed empty continuation and rejects a repeated page after restart", async () => {
	const a = member(19);
	const blob = await image();
	const { ticket, cid, manifest } = await start(
		a,
		Array.from({ length: 16 }, () => post(blob)),
	);
	await restoreMemberPicture(a, ticket, cid, png);
	const page = await readMemberRecovery(a, ticket);
	expect(page.entries).toHaveLength(16);
	expect(page.next).toEqual({
		cid,
		recordUri: `at://${a.DID}/${collection}/015`,
	});
	expect(await verifyMemberRecovery(a, ticket, manifest)).toEqual({
		sealed: false,
		next: page.next,
	});
	await evictDurableObject(account(a));
	const resumed = await readMemberRecovery(a, ticket, page.next);
	expect(resumed).toMatchObject({
		entries: [],
		end: true,
		matched: 16,
		verifiedThrough: page.next,
		sealed: false,
	});
	await expect(verifyMemberRecovery(a, ticket, manifest)).rejects.toThrow(
		"InvalidCursor",
	);
	await expect(
		verifyMemberRecovery(a, ticket, {
			after: page.next,
			entries: [],
			end: false,
		}),
	).rejects.toThrow("ManifestMismatch");
	expect((await state(a)).head.phase).toBe("closed");
	expect(
		(
			await verifyMemberRecovery(a, ticket, {
				after: page.next,
				entries: [],
				end: true,
			})
		).sealed,
	).toBe(true);
});

it("invalidates a seal on a same-head reimport and ignores an existing file", async () => {
	const a = member(20);
	const { ticket, cid, manifest, expected, car } = await start(a);
	await restoreMemberPicture(a, ticket, cid, png);
	await verifyMemberRecovery(a, ticket, manifest);
	const next = await importMemberRepository(a, expected, car);
	expect(next.generation).toBeGreaterThan(ticket.generation);
	expect(next.importId).not.toBe(ticket.importId);
	await expect(readMemberRecovery(a, ticket)).rejects.toThrow(
		"RecoveryChanged",
	);
	expect((await readMemberRecovery(a, next)).entries[0]?.present).toBe(false);
	expect((await state(a)).head.phase).toBe("closed");
	expect((await activateHTTP(a)).status).toBe(409);
});

it("invalidates a seal on an older same-head write through downgrade and upgrade", async () => {
	const a = member(21);
	const { ticket, cid, manifest } = await start(a);
	await restoreMemberPicture(a, ticket, cid, png);
	await verifyMemberRecovery(a, ticket, manifest);
	await change(
		a,
		"UPDATE repo_state SET root_cid=root_cid,rev=rev; UPDATE member_media SET indexedHead=(SELECT root_cid FROM repo_state),phase='ready'",
	);
	await evictDurableObject(account(a));
	await readMemberMediaUsage(a);
	expect((await state(a)).progress).toEqual([]);
	expect((await state(a)).head.phase).toBe("closed");
	expect((await activateHTTP(a)).status).toBe(409);
});

it("discards verification on a record change during recovery", async () => {
	const a = member(22);
	const { ticket, cid, manifest } = await start(a);
	await restoreMemberPicture(a, ticket, cid, png);
	await change(
		a,
		"UPDATE blocks SET bytes=x'00' WHERE cid IN (SELECT recordCid FROM record_blob)",
	);
	await expect(verifyMemberRecovery(a, ticket, manifest)).rejects.toThrow(
		"RecoveryChanged",
	);
	expect((await state(a)).head.phase).toBe("closed");
});

it.each([
	["head", 23, "UPDATE repo_state SET root_cid='changed'"],
	["generation", 24, "UPDATE member_media SET generation=generation+1"],
	["incarnation", 25, "UPDATE member_file SET incarnation='changed'"],
	["reference", 26, "UPDATE record_blob SET recordCid='changed'"],
] as const)(
	"restarts verification after a change of %s during the final read",
	async (_, i, sql) => {
		const { storage, get } = observe(),
			a = member(i, storage);
		const { ticket, cid, manifest } = await start(a);
		await restoreMemberPicture(a, ticket, cid, png);
		get.mockImplementationOnce(async (key) => {
			await change(a, sql);
			return env.BLOBS!.get(key);
		});
		await expect(verifyMemberRecovery(a, ticket, manifest)).rejects.toThrow(
			"RecoveryChanged",
		);
		expect((await state(a)).progress).toEqual([]);
	},
);

it("records signed references for both an existing draft and a restored file", async () => {
	const a = mediaMember(rows[0]!, env.BLOBS!, 33);
	const flow = await approval(a, identity(), "atproto blob:image/*");
	await flow.register();
	const tokens = await flow.exchange();
	const cid = await pictureCid(png);
	const upload = await flow.resource(
		tokens,
		"/xrpc/com.atproto.repo.uploadBlob",
		{ ...a, MEDIA_APPROVAL: { cid, intent: "draft" } },
		undefined,
		undefined,
		{ data: png, type: "image/png" },
	);
	expect(upload.status).toBe(200);
	expect((await state(a)).files[0]!.everReferenced).toBe(0);
	const { ticket, manifest } = await start(a, [
		post(await image()),
		post(await image(second)),
	]);
	for (const bytes of [png, second])
		await restoreMemberPicture(a, ticket, await pictureCid(bytes), bytes);
	await verifyMemberRecovery(a, ticket, manifest);
	using repo = await account(a).repo();
	await repo.activateAccount();
	expect((await state(a)).files).toMatchObject([
		{ everReferenced: 1, due: null },
		{ everReferenced: 1, due: null },
	]);
	expect((await readMemberMediaUsage(a)).activeStages).toBe(1);
});

it("keeps the old life charged until seal and applies the full collection grace", async () => {
	const { storage, remove } = observe(),
		a = member(27, storage);
	const { ticket, cid, manifest } = await start(a, [
		post(await image()),
		post(await image(second)),
	]);
	for (const bytes of [png, second])
		await restoreMemberPicture(a, ticket, await pictureCid(bytes), bytes);
	await verifyMemberRecovery(a, ticket, manifest);
	using repo = await account(a).repo();
	await repo.activateAccount();
	await repo.deactivateAccount();
	const next = await start(a);
	await change(a, "UPDATE member_file SET due=1");
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	expect(remove).not.toHaveBeenCalled();
	expect((await readMemberMediaUsage(a)).usedObjects).toBe(2);
	await restoreMemberPicture(a, next.ticket, cid, png);
	const before = Date.now();
	await verifyMemberRecovery(a, next.ticket, next.manifest);
	const files = (await state(a)).files;
	expect(files.find((f) => f.cid !== cid)?.due).toBeGreaterThanOrEqual(
		before + 48 * 3600000,
	);
	expect(files.find((f) => f.cid === cid)?.due).toBeNull();
	await repo.activateAccount();
	expect((await collectMemberMedia(a)).deleted).toBe(0);
	await change(a, "UPDATE member_file SET due=1");
	expect((await collectMemberMedia(a)).deleted).toBe(1);
	expect((await readMemberPicture(a, cid, allow))?.bytes).toEqual(png);
});

it("rejects another member and a different import receipt on every private page", async () => {
	const a = member(28),
		b = member(29);
	const first = await start(a),
		other = await start(b);
	await expect(readMemberRecovery(b, first.ticket)).rejects.toThrow(
		"RecoveryOwnerMismatch",
	);
	await expect(
		readMemberRecovery(b, { ...other.ticket, importId: first.ticket.importId }),
	).rejects.toThrow("RecoveryChanged");
	await expect(
		restoreMemberPicture(b, first.ticket, first.cid, png),
	).rejects.toThrow("RecoveryOwnerMismatch");
	await expect(
		verifyMemberRecovery(b, first.ticket, first.manifest),
	).rejects.toThrow("RecoveryOwnerMismatch");
});

it("never interprets a failed inventory read as empty", async () => {
	const a = member(30);
	const { ticket, manifest } = await start(a);
	await change(a, "DROP TABLE record_blob");
	await expect(readMemberRecovery(a, ticket)).rejects.toThrow();
	await expect(
		verifyMemberRecovery(a, ticket, { ...manifest, entries: [] }),
	).rejects.toThrow();
});

it("retires the old writer permanently across a switch and eviction", async () => {
	const a = member(31);
	const { ticket, cid, manifest, expected, car } = await start(a);
	await restoreMemberPicture(a, ticket, cid, png);
	await verifyMemberRecovery(a, ticket, manifest);
	{
		using old = await account(a).repo();
		await expect(
			retireMemberWriter(a, { ...expected, rev: "stale" }),
		).rejects.toThrow("RecoveryChanged");
		await retireMemberWriter(a, expected);
		await retireMemberWriter(a, expected);
		await expect(Promise.resolve(old.activateAccount())).rejects.toThrow(
			"WriterRetired",
		);
	}
	await evictDurableObject(account(a));
	await expect(importMemberRepository(a, expected, car)).rejects.toThrow(
		"WriterRetired",
	);
	expect(await readMemberPicture(a, cid, allow)).toBeNull();
	await expect(change(a, "UPDATE repo_state SET rev='late'")).rejects.toThrow(
		"WriterRetired",
	);
	expect((await state(a)).head).toMatchObject({
		active: 0,
		retired: 1,
		phase: "closed",
	});
});

it("rolls back reset, seal and activation interruptions", async () => {
	const a = member(32);
	const { ticket, cid, manifest } = await start(a);
	await restoreMemberPicture(a, ticket, cid, png);
	const closed = await state(a);
	await change(
		a,
		"CREATE TRIGGER fail_seal BEFORE UPDATE OF phase ON member_media WHEN NEW.phase='sealed' BEGIN SELECT RAISE(ABORT,'interrupted'); END",
	);
	await expect(verifyMemberRecovery(a, ticket, manifest)).rejects.toThrow(
		"interrupted",
	);
	expect(await state(a)).toEqual(closed);
	await change(a, "DROP TRIGGER fail_seal");
	await verifyMemberRecovery(a, ticket, manifest);
	const sealed = await state(a);
	using repo = await account(a).repo();
	await change(
		a,
		"CREATE TRIGGER fail_activation BEFORE UPDATE OF visible ON record_blob BEGIN SELECT RAISE(ABORT,'interrupted'); END",
	);
	await expect(Promise.resolve(repo.activateAccount())).rejects.toThrow(
		"interrupted",
	);
	expect(await state(a)).toEqual(sealed);
	await change(
		a,
		"DROP TRIGGER fail_activation; CREATE TRIGGER fail_reset BEFORE DELETE ON record_blob BEGIN SELECT RAISE(ABORT,'interrupted'); END",
	);
	await expect(Promise.resolve(repo.resetMigration())).rejects.toThrow(
		"interrupted",
	);
	expect(await state(a)).toEqual(sealed);
	await change(a, "DROP TRIGGER fail_reset");
	await repo.resetMigration();
	const reset = await state(a);
	expect(reset).toMatchObject({
		refs: [],
		progress: [],
		blocks: [],
		head: { phase: "closed", root_cid: null },
	});
	expect(reset.files).toEqual(sealed.files);
	expect((await activateHTTP(a)).status).toBe(409);
});

it("drops a stale PUT completion after another import", async () => {
	const { storage, get } = observe(),
		a = member(33, storage);
	const { ticket, cid, expected, car } = await start(a);
	let next: typeof ticket | undefined;
	get.mockImplementationOnce(async (key) => {
		next = await importMemberRepository(a, expected, car);
		return env.BLOBS!.get(key);
	});
	await expect(restoreMemberPicture(a, ticket, cid, png)).rejects.toThrow(
		"RecoveryChanged",
	);
	expect((await readMemberRecovery(a, next!)).entries[0]?.present).toBe(false);
	await restoreMemberPicture(a, next!, cid, png);
	expect((await readMemberMediaUsage(a)).usedObjects).toBe(1);
});

it("rejects a missing incarnation at activation even after a seal", async () => {
	const a = member(34);
	const { ticket, cid, manifest } = await start(a);
	await restoreMemberPicture(a, ticket, cid, png);
	await verifyMemberRecovery(a, ticket, manifest);
	await change(a, "UPDATE record_blob SET verified=NULL");
	using repo = await account(a).repo();
	await expect(Promise.resolve(repo.activateAccount())).rejects.toThrow(
		"RecoveryIncomplete",
	);
	await expect(change(a, "UPDATE repo_state SET active=1")).rejects.toThrow(
		"RecoveryIncomplete",
	);
	expect(await repo.getActive()).toBe(false);
});

it("publishes only a complete seal on older SQL activation", async () => {
	const a = member(40);
	const { ticket, cid, manifest } = await start(a);
	await restoreMemberPicture(a, ticket, cid, png);
	await verifyMemberRecovery(a, ticket, manifest);
	await change(a, "UPDATE repo_state SET active=1");
	const after = await state(a);
	expect(after.head).toMatchObject({ phase: "ready", active: 1 });
	expect(after.progress).toEqual([]);
	expect((await readMemberPicture(a, cid, allow))?.bytes).toEqual(png);
});

it("advances across a partially verified multi-page manifest and resumes", async () => {
	const a = member(35);
	const blob = await image(),
		other = await image(second);
	const { ticket, cid, manifest } = await start(a, [
		...Array.from({ length: 16 }, () => post(blob)),
		post(other),
	]);
	await restoreMemberPicture(a, ticket, cid, png);
	await restoreMemberPicture(a, ticket, other.ref.$link, second);
	const first = { ...manifest, entries: manifest.entries.slice(0, 16) };
	const { next } = await verifyMemberRecovery(a, ticket, first);
	await evictDurableObject(account(a));
	const page = await readMemberRecovery(a, ticket, next);
	expect(page.entries).toHaveLength(1);
	expect(page.matched).toBe(16);
	expect(page.verifiedThrough).toEqual(next);
	expect(
		(
			await verifyMemberRecovery(a, ticket, {
				after: next,
				entries: manifest.entries.slice(16),
				end: true,
			})
		).sealed,
	).toBe(true);
});

it("leaves import and direct activation available without MEDIA", async () => {
	const row = rows[2]!;
	const a = plainMember(row);
	const { car, expected } = await archive(a);
	using repo = await account(a).repo();
	await repo.deactivateAccount();
	expect((await repo.importRepo(car)).cid).toBe(expected.head);
	expect((await repo.listReferencedBlobs(16)).blobs).toHaveLength(1);
	await repo.activateAccount();
	expect(await repo.getActive()).toBe(true);
	await expect(importMemberRepository(a, expected, car)).rejects.toThrow(
		"MediaClosed",
	);
});

it("keeps standalone CAR import and reactivation independent of a media seal", async () => {
	const row = { ...rows[1]!, ...env };
	const standalone = env.ACCOUNT.get(env.ACCOUNT.newUniqueId());
	using repo = await standalone.repo();
	const { car, expected } = await archive(row);
	await repo.deactivateAccount();
	expect((await repo.importRepo(car)).cid).toBe(expected.head);
	expect(await repo.countExpectedBlobs()).toBe(1);
	await repo.activateAccount();
	expect(await repo.getActive()).toBe(true);
});

it("prevents publication by the old object with a retained grant after the switch", async () => {
	const a = member(36);
	const flow = await approval(
		a,
		identity(),
		"atproto transition:generic blob:image/*",
	);
	await flow.register();
	const tokens = await flow.exchange();
	const { ticket, expected, cid, manifest } = await start(a);
	await restoreMemberPicture(a, ticket, cid, png);
	await verifyMemberRecovery(a, ticket, manifest);
	using repo = await account(a).repo();
	await retireMemberWriter(a, expected);
	// Simulate a delayed task that still has the old route, grant and stub.
	const activation = await activateHTTP(a);
	const late = await flow.resource(
		tokens,
		"/xrpc/com.atproto.repo.createRecord",
		a,
		{ repo: a.DID, collection, rkey: now(), record: post(await image()) },
	);
	expect(late.ok).toBe(false);
	expect((await repo.getStatus()).head).toBe(expected.head);
	expect(activation.status).toBe(409);
	expect(await readMemberPicture(a, cid, allow)).toBeNull();
});

it("keeps managed inventory private on the generic migration route", async () => {
	const a = member(37);
	await start(a);
	const response = await fetchMember(
		new Request(
			"https://" + a.PDS_HOSTNAME + "/xrpc/com.atproto.repo.listMissingBlobs",
			{
				headers: { Authorization: "Bearer " + a.AUTH_TOKEN },
			},
		),
		a,
		createExecutionContext(),
	);
	expect(response.status).toBe(403);
	expect(await response.json()).toEqual({ error: "PrivateRecoveryRequired" });
});

function accountStatus(a: MemberEnv) {
	return fetchMember(
		new Request(
			"https://" +
				a.PDS_HOSTNAME +
				"/xrpc/com.atproto.server.checkAccountStatus",
			{
				headers: { Authorization: "Bearer " + a.AUTH_TOKEN },
			},
		),
		a,
		createExecutionContext(),
	);
}

it("reports only checked files in managed migration status", async () => {
	const a = member(38);
	const { ticket, cid, manifest } = await start(a);
	using repo = await account(a).repo();
	await repo.trackBlob(cid, png.length, "image/png");
	expect(await (await accountStatus(a)).json()).toMatchObject({
		active: false,
		activated: false,
		expectedBlobs: 1,
		importedBlobs: 0,
	});
	await restoreMemberPicture(a, ticket, cid, png);
	expect(await (await accountStatus(a)).json()).toMatchObject({
		active: false,
		expectedBlobs: 1,
		importedBlobs: 1,
	});
	await verifyMemberRecovery(a, ticket, manifest);
	await repo.activateAccount();
	expect(await (await accountStatus(a)).json()).toMatchObject({
		active: true,
		activated: true,
		expectedBlobs: 1,
		importedBlobs: 1,
	});
});

it("reports a failed managed status read as unavailable", async () => {
	const a = member(39);
	await start(a);
	await change(a, "DROP TABLE record_blob");
	expect((await accountStatus(a)).status).toBe(503);
});
