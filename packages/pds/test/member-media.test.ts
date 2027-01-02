import {
	png,
	jpg,
	restarted,
	large,
	second,
	observe,
	countedMember,
} from "./member-pictures";
import {
	createExecutionContext,
	evictDurableObject,
	runDurableObjectAlarm,
} from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { account, approval, identity, retire } from "./member-approval";
import { env, runInDurableObject, worker } from "./helpers";
import { mediaMember, slots } from "./fixtures/pds-worker/members";
import {
	collectMemberMedia,
	createMemberMediaStorage,
	fetchMember,
	memberObjectId,
	readMemberMediaUsage,
	type MemberEnv,
	type MemberMedia,
} from "../src/index";
import {
	bindMember,
	initializeMember,
	mediaProof,
	mediaStore,
	snapshotMember,
} from "../src/account-routing";
import { createAccessToken } from "../src/session";
import { nextMediaAlarm } from "../src/member-media-store";
import { pictureType } from "../src/member-picture";
import { createServiceJwt, getSigningKeypair } from "../src/service-auth";
import { pictureCid, type MediaQuota } from "../src/member-media-storage";

const rows = slots(env);
const bucket = env.BLOBS!;
const row = (i: number, storage = bucket): MemberEnv & { MEDIA: MemberMedia } =>
	mediaMember(rows[i % 6]!, storage, Math.floor(i / 6));
const path = "/xrpc/com.atproto.repo.uploadBlob";
const day = 86_400_000;
const hour = 3_600_000;
const scoped = "atproto blob:image/*";

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function call(
	member: MemberEnv,
	path = "/.well-known/did.json",
	init?: RequestInit,
) {
	return fetchMember(
		new Request("https://" + member.PDS_HOSTNAME + path, init),
		member,
		createExecutionContext(),
	);
}

async function client(
	member: MemberEnv,
	scope = scoped,
	register = true,
	approvedClient?: string,
) {
	const flow = await approval(member, identity(), scope, approvedClient);
	const receipt = register ? await flow.register() : "";
	const tokens = await flow.exchange();
	const upload = async (
		bytes: Uint8Array = png,
		intent = "draft",
		target = member,
		body: BodyInit = bytes,
		type = "image/png",
	) =>
		flow.resource(
			tokens,
			path,
			{ ...target, MEDIA_APPROVAL: { cid: await pictureCid(bytes), intent } },
			undefined,
			undefined,
			{ data: body, type },
		);
	return { upload, receipt, tokens };
}

function state(member: MemberEnv) {
	return runInDurableObject(account(member), async (_, ctx) => {
		const sql = ctx.storage.sql;
		return {
			...sql
				.exec<{
					usedObjects: number;
					usedBytes: number;
					phase: string;
				}>("SELECT usedBytes,usedObjects,phase FROM member_media")
				.one(),
			files: sql
				.exec("SELECT cid,incarnation,state FROM member_file ORDER BY cid")
				.toArray(),
			stages: sql
				.exec("SELECT intent FROM member_stage ORDER BY intent")
				.toArray(),
		};
	});
}

it("rejects an exchanged adapter before dispatch", async () => {
	const a = row(0),
		b = row(1);
	expect(
		(await call({ ...a, MEDIA: { ...a.MEDIA, storage: b.MEDIA.storage } }))
			.status,
	).toBe(503);
});

it("refuses a duplicate prefix even if both directory rows agree", async () => {
	const a = row(0),
		b = row(1);
	const storage = createMemberMediaStorage(
		bucket,
		"private",
		memberObjectId(a, a.MEMBER.id),
	);
	await runInDurableObject(account(b), async (_, ctx) => {
		await expect(
			initializeMember(ctx, { ...b, MEDIA: { ...b.MEDIA, storage } }),
		).rejects.toThrow("Invalid member media");
	});
});

it("binds client, policy, placement, origin and fixed limits in the independent proof", async () => {
	const a = row(0);
	expect((await call(a)).status).toBe(200);
	// Policy 1 is the only valid version. Also check its presence in the proof
	// so rejecting an unknown version during validation cannot mask omission.
	const id = account(a).id;
	expect(mediaProof(a.MEDIA, id)).toEqual({
		placement: { namespace: "private", owner: id.toString() },
		clientId: a.MEDIA.clientId,
		policy: 1,
		origin: a.MEDIA.origin,
		limits: {
			maxFileBytes: 512,
			maxPixels: 16,
			maxStages: 4,
			collectionLimit: 1,
		},
	});
	for (const name of [
		"maxFileBytes",
		"maxPixels",
		"maxStages",
		"collectionLimit",
	] as const) {
		const n = a.MEDIA.limits[name];
		const limits = { ...a.MEDIA.limits, [name]: n === 1 ? 2 : n - 1 };
		expect(
			(await call({ ...a, MEDIA: { ...a.MEDIA, limits } })).status,
			name,
		).toBe(503);
	}
	const storage = createMemberMediaStorage(bucket, "other", account(a).id);
	for (const change of [
		{ storage },
		{ clientId: "https://other.invalid/" },
		{ policy: 2 as 1 },
		{ origin: "https://other.invalid" },
	])
		expect(
			(await call({ ...a, MEDIA: { ...a.MEDIA, ...change } })).status,
			Object.keys(change)[0],
		).toBe(503);
	expect((await call({ ...a, BLOBS: bucket })).status).toBe(503);
});

it("revalidates both allowances in the reservation transaction", async () => {
	const a = row(104);
	const user = identity();
	const flow = await approval(a, user, scoped);
	await flow.register();
	const tokens = await flow.exchange();
	const grant = {
		accessToken: tokens.access_token,
		clientId: a.MEDIA.clientId,
		dpopJkt: (await user).dpopJkt,
		scope: scoped,
		end: tokens.den_grant_expires_at_ms!,
	};
	const picture = {
		cid: await pictureCid(png),
		mime: "image/png",
		size: png.length,
		intent: "draft",
	};
	using ledger = await mediaStore(await bindMember(a));
	expect(await ledger.check(grant)).toBeNull();
	for (const quota of [
		{ maxBytes: "unlimited" },
		{ maxObjects: "unlimited" },
		{ maxBytes: 2 ** 40 + 1, maxObjects: 1 },
		{ maxBytes: 1024, maxObjects: 1_000_001 },
		{ maxBytes: -1, maxObjects: 1 },
		{ maxBytes: 1024, maxObjects: "Unlimited" },
	]) {
		await expect(
			Promise.resolve(ledger.reserve(grant, picture, quota as MediaQuota)),
		).rejects.toThrow("Invalid member media limit");
	}
	expect((await state(a)).usedObjects).toBe(0);
});

it("requires every limit and accepts unlimited only for bytes and objects", async () => {
	const a = row(0);
	const ceilings = {
		maxFileBytes: 2_000_000,
		maxPixels: 32_000_000,
		maxStages: 16,
		collectionLimit: 20,
		maxBytes: 2 ** 40,
		maxObjects: 1_000_000,
	};
	for (const [name, cap] of Object.entries(ceilings)) {
		const quota = name === "maxBytes" || name === "maxObjects";
		const rest: Partial<MemberMedia["limits"]> = { ...a.MEDIA.limits };
		delete rest[name as keyof typeof ceilings];
		const status = async (limits: object) =>
			(
				await call({
					...a,
					MEDIA: { ...a.MEDIA, limits: limits as MemberMedia["limits"] },
				})
			).status;
		expect(await status(rest), "missing " + name).toBe(503);
		for (const value of [
			undefined,
			null,
			true,
			"Unlimited",
			"1",
			0,
			-1,
			0.5,
			Infinity,
			NaN,
			cap + 1,
		]) {
			expect(await status({ ...rest, [name]: value }), name + "=" + value).toBe(
				503,
			);
		}
		expect(await status({ ...rest, [name]: "unlimited" }), name).toBe(
			quota ? 200 : 503,
		);
		if (quota) expect(await status({ ...rest, [name]: cap }), name).toBe(200);
		else {
			const limits = { ...a.MEDIA.limits, [name]: "unlimited" };
			expect(
				() => snapshotMember({ ...a, MEDIA: { ...a.MEDIA, limits } }),
				name,
			).toThrow("Invalid member media limit");
		}
	}
});

it("rejects invalid draft seconds and binds the optional lifetime in the proof", async () => {
	const a = row(186);
	const withSeconds = (value: unknown) => ({
		...a,
		MEDIA: {
			...a.MEDIA,
			limits: { ...a.MEDIA.limits, maxDraftSeconds: value as number },
		},
	});
	for (const value of [
		undefined,
		null,
		true,
		"3600",
		"unlimited",
		0,
		-1,
		3599,
		3600.5,
		NaN,
		Infinity,
		259_201,
	]) {
		expect(() => snapshotMember(withSeconds(value)), String(value)).toThrow(
			"Invalid member media limit",
		);
	}
	for (const value of [3600, 86_400, 259_200])
		expect(
			snapshotMember(withSeconds(value)).MEDIA!.limits.maxDraftSeconds,
		).toBe(value);
	expect((await call(a)).status).toBe(200);
	expect((await call(withSeconds(3601))).status).toBe(503);
	const missing: typeof a = withSeconds(3600);
	delete missing.MEDIA.limits.maxDraftSeconds;
	expect((await call(missing)).status).toBe(503);
});

it("pins the owner and namespace on restart", async () => {
	const a = row(2);
	await account(a).healthCheck();
	await evictDurableObject(account(a));
	await runInDurableObject(account(a), async (_, ctx) => {
		const storage = createMemberMediaStorage(bucket, "other", ctx.id);
		await expect(
			initializeMember(ctx, { ...a, MEDIA: { ...a.MEDIA, storage } }),
		).rejects.toThrow("owner conflict");
		await expect(
			initializeMember(ctx, { ...a, DID: row(1).DID }),
		).rejects.toThrow("owner conflict");
	});
});

it("charges two owners separately for identical bytes under different prefixes", async () => {
	const { put, storage } = observe();
	const a = row(0, storage),
		b = row(1, storage);
	const left = await client(a),
		right = await client(b);
	const [first, other] = await Promise.all([left.upload(), right.upload()]);
	expect(first.status).toBe(200);
	expect(other.status).toBe(200);
	const value = {
		blob: {
			$type: "blob",
			ref: { $link: await pictureCid(png) },
			mimeType: "image/png",
			size: png.length,
		},
	};
	expect(await first.json()).toEqual(value);
	expect(await other.json()).toEqual(value);
	expect(put).toHaveBeenCalledTimes(2);
	for (const m of [a, b]) {
		const saved = await state(m);
		expect(saved).toMatchObject({ usedBytes: png.length, usedObjects: 1 });
		expect(put.mock.calls.map((args) => args[0])).toContain(
			`den-at/v1/${account(m).id}/${value.blob.ref.$link}/${saved.files[0]!.incarnation}`,
		);
	}
	expect((await left.upload(png, "draft", b)).status).toBe(401);
});

it("requires a registered grant and an explicit blob permission", async () => {
	const a = row(3);
	const foreign = await client(
		a,
		scoped,
		true,
		"https://other.invalid/metadata.json",
	);
	expect((await foreign.upload()).status).toBe(401);
	const bare = await client(a, scoped, false);
	expect((await bare.upload()).status).toBe(401);
	for (const scope of [
		"atproto",
		"atproto transition:generic",
		"atproto blob:video/*",
	]) {
		const wrong = await client(a, scope);
		expect((await wrong.upload()).status).toBe(403);
	}
	expect((await call(a, path, { method: "POST", body: png })).status).toBe(401);
	for (const token of [
		a.AUTH_TOKEN,
		await createAccessToken(a.JWT_SECRET, a.DID, a.DID),
		await createServiceJwt({
			iss: a.DID,
			aud: a.DID,
			keypair: await getSigningKeypair(a),
			lxm: "com.atproto.repo.uploadBlob",
		}),
	]) {
		expect(
			(
				await call(a, path, {
					method: "POST",
					body: png,
					headers: { Authorization: "Bearer " + token },
				})
			).status,
		).toBe(401);
	}
	expect((await state(a)).usedObjects).toBe(0);
});

it("uses the actual picture type even under a forged image header", async () => {
	const a = row(4);
	const narrow = await client(a, "atproto blob:image/png");
	expect((await narrow.upload(jpg)).status).toBe(403);
	const full = await client(a);
	const jpeg = await full.upload(jpg);
	expect(jpeg.status).toBe(200);
	expect(await jpeg.json()).toMatchObject({
		blob: { mimeType: "image/jpeg", size: jpg.length },
	});
	expect((await full.upload(png, "next", a, jpg)).status).toBe(403);
});

it("rejects malformed frames, metadata, excessive dimensions and ambiguous containers", async () => {
	const { upload } = await client(row(5));
	const insert = (chunk: number[]) =>
		new Uint8Array([...png.slice(0, 33), ...chunk, ...png.slice(33)]);
	const animated = insert([
		0, 0, 0, 8, 97, 99, 84, 76, 0, 0, 0, 1, 0, 0, 0, 0, 180, 45, 233, 160,
	]);
	const text = insert([
		0, 0, 0, 8, 116, 69, 88, 116, 115, 101, 99, 114, 101, 116, 0, 120, 11, 247,
		152, 245,
	]);
	const corrupt = png.slice();
	corrupt[48] = 0;
	for (const bytes of [
		new TextEncoder().encode("<svg/>"),
		png.slice(0, 8),
		animated,
		text,
		corrupt,
		large,
		new Uint8Array([...png, ...jpg]),
		jpg.slice(0, -1),
		new Uint8Array([...jpg, ...png]),
		new Uint8Array([255, 216, 255, 225, 0, 4, 1, 2, ...jpg.slice(2)]),
	]) {
		expect(await (await upload(bytes)).json()).toMatchObject({
			error: "InvalidPicture",
		});
	}
});

it("accepts the restarts of a scan only as declared, in order and complete", () => {
	const type = (bytes: Uint8Array) => pictureType(bytes, 1600);
	const at = (marker: number) =>
		restarted.findIndex((n, i) => n === 255 && restarted[i + 1] === marker);
	const change = (index: number, ...values: number[]) => {
		const bytes = restarted.slice();
		bytes.set(values, index);
		return bytes;
	};
	const cut = (from: number, to: number, ...values: number[]) =>
		new Uint8Array([
			...restarted.slice(0, from),
			...values,
			...restarted.slice(to),
		]);
	const declared = at(0xdd),
		first = at(0xd0),
		second = at(0xd1),
		end = restarted.length - 2;
	expect(type(restarted)).toBe("image/jpeg");
	const bad = {
		"no declared interval": cut(declared, declared + 6),
		"an interval of zero": change(declared + 4, 0, 0),
		"an interval that needs one more restart": change(declared + 4, 0, 2),
		"an interval that needs one restart less": change(declared + 4, 0, 5),
		"a second interval": cut(declared, declared, 255, 0xdd, 0, 4, 0, 3),
		"an interval of the wrong length": cut(
			declared,
			declared + 6,
			...[255, 0xdd, 0, 5, 0, 3, 0],
		),
		"the wrong order": change(second + 1, 0xd0),
		"a missing restart": cut(second, second + 2),
		"a restart after the last one": cut(end, end, 255, 0xd2, 1),
		"an empty part in the middle": cut(first + 2, second),
		"an empty part at the end": cut(second + 2, end),
		"another marker in the scan": change(first + 1, 0xe1),
		"data after the picture": new Uint8Array([...restarted, ...png]),
	};
	for (const [name, bytes] of Object.entries(bad))
		expect(type(bytes), name).toBeNull();
	// A restart without a declared interval stays refused in a single block.
	const single = jpg.length - 2;
	expect(
		type(
			new Uint8Array([
				...jpg.slice(0, single),
				...[255, 0xd0, 1],
				...jpg.slice(single),
			]),
		),
	).toBeNull();
});

it("stops an oversized stream before buffering the tail", async () => {
	const a = row(12);
	const { upload } = await client(a);
	let pulls = 0;
	const cancel = vi.fn();
	const stream = new ReadableStream<Uint8Array>(
		{
			pull(c) {
				pulls++;
				if (pulls === 4) c.close();
				else c.enqueue(new Uint8Array(300));
			},
			cancel,
		},
		{ highWaterMark: 0 },
	);
	const res = await upload(png, "draft", a, stream);
	expect(await res.json()).toMatchObject({ error: "BlobTooLarge" });
	expect(pulls).toBe(2);
	expect(cancel).toHaveBeenCalledTimes(1);
	expect((await state(a)).usedObjects).toBe(0);
});

it("checks retirement at the end of the body before reserving or writing", async () => {
	const { storage, put } = observe();
	const a = row(13, storage);
	const { upload, receipt } = await client(a);
	let pulls = 0;
	const stream = new ReadableStream<Uint8Array>(
		{
			async pull(c) {
				pulls++;
				if (pulls === 1) {
					await retire(receipt, a);
					c.enqueue(png);
				} else c.close();
			},
		},
		{ highWaterMark: 0 },
	);
	expect((await upload(png, "draft", a, stream)).status).toBe(401);
	expect(pulls).toBe(2);
	expect(put).not.toHaveBeenCalled();
	expect((await state(a)).usedObjects).toBe(0);
});

it("withholds the reference on revocation during PUT", async () => {
	const { put, storage } = observe();
	const a = row(14, storage);
	const { upload, receipt } = await client(a);
	put.mockImplementationOnce(async (...args) => {
		const saved = await bucket.put(...args);
		await retire(receipt, a);
		return saved;
	});
	const result = await upload();
	expect(put).toHaveBeenCalledTimes(1);
	expect(result.status).toBe(401);
	expect(await result.json()).not.toHaveProperty("blob");
	expect(await state(a)).toMatchObject({
		usedObjects: 1,
		files: [{ state: "ready" }],
	});
});

it("withholds the reference at the exclusive grant end during PUT", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const { put, storage } = observe();
	const a = row(15, storage);
	const { upload, tokens } = await client(a);
	put.mockImplementationOnce(async (...args) => {
		const saved = await bucket.put(...args);
		vi.setSystemTime(tokens.den_grant_expires_at_ms!);
		return saved;
	});
	const result = await upload();
	expect(put).toHaveBeenCalledTimes(1);
	expect(result.status).toBe(401);
	expect(await state(a)).toMatchObject({
		usedBytes: png.length,
		usedObjects: 1,
	});
});

it("reuses a verified reservation after a lost answer and a duplicate retry", async () => {
	const { put, get, storage } = observe();
	const a = row(6, storage);
	const { upload } = await client(a);
	put.mockImplementationOnce(async (...args) => {
		await bucket.put(...args);
		throw new Error("lost R2 answer");
	});
	expect((await upload()).status).toBe(503);
	expect(await state(a)).toMatchObject({
		files: [{ state: "writing" }],
		usedObjects: 1,
		usedBytes: png.length,
	});
	a.MEDIA.limits.maxBytes = 1;
	const original = await upload();
	expect(original.status).toBe(200);
	const again = await upload();
	expect(again.status).toBe(200);
	expect(await again.json()).toEqual(await original.json());
	expect(await (await upload(second)).json()).toMatchObject({
		error: "MediaConflict",
	});
	expect((await upload(png, "another")).status).toBe(200);
	expect(put).toHaveBeenCalledTimes(1);
	expect(get).toHaveBeenCalledTimes(3);
	expect(await state(a)).toMatchObject({
		files: [{ state: "ready" }],
		usedObjects: 1,
		usedBytes: png.length,
		stages: [{ intent: "another" }, { intent: "draft" }],
	});
});

it("retries an absent PUT on the same incarnation after a storage error and eviction", async () => {
	const { put, storage, get } = observe();
	const a = row(7, storage);
	put.mockRejectedValueOnce(new Error("interrupted"));
	const { upload } = await client(a);
	expect((await upload()).status).toBe(503);
	await evictDurableObject(account(a));
	expect(await state(a)).toMatchObject({
		files: [{ state: "writing" }],
		usedObjects: 1,
		usedBytes: png.length,
	});
	get.mockRejectedValueOnce(new Error("unknown"));
	expect((await upload()).status).toBe(503);
	expect(put).toHaveBeenCalledTimes(1);
	const retried = await upload();
	expect(retried.status).toBe(200);
	expect(await retried.json()).toMatchObject({
		blob: { ref: { $link: await pictureCid(png) } },
	});
	expect(get).toHaveBeenCalledTimes(2);
	expect(put).toHaveBeenCalledTimes(2);
	expect(put.mock.calls[1]).toEqual(put.mock.calls[0]);
	expect(put.mock.calls[1]![2]).toMatchObject({
		onlyIf: { etagDoesNotMatch: "*" },
	});
	expect(await state(a)).toMatchObject({
		usedObjects: 1,
		usedBytes: png.length,
		files: [{ state: "ready" }],
	});
});

it("collects a never-written file only after grace and confirmed deletion", async () => {
	const at = clock();
	const { put, get, storage, remove } = observe();
	const a = row(11, storage);
	put.mockRejectedValueOnce(new Error("no delivery"));
	expect((await (await client(a)).upload()).status).toBe(503);
	at(2.999);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	expect(await state(a)).toMatchObject({
		usedObjects: 1,
		stages: [{ intent: "draft" }],
	});
	at(3);
	remove.mockRejectedValueOnce(new Error("no answer"));
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 1 });
	expect(await state(a)).toMatchObject({
		usedBytes: png.length,
		usedObjects: 1,
		files: [{ state: "deleting" }],
	});
	expect(await collectMemberMedia(a)).toEqual({ deleted: 1, failed: 0 });
	expect(remove.mock.calls).toEqual([
		[put.mock.calls[0]![0]],
		[put.mock.calls[0]![0]],
	]);
	expect(get).not.toHaveBeenCalled();
	expect(await state(a)).toMatchObject({
		usedBytes: 0,
		usedObjects: 0,
		files: [],
		stages: [],
	});
	expect((await (await client(a)).upload()).status).toBe(200);
	expect(put.mock.calls[1]![0]).not.toBe(put.mock.calls[0]![0]);
});

it("admits another picture once the write deadline and margin have passed", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const now = Date.now();
	const { put, storage } = observe();
	const a = row(35, storage);
	const { upload } = await client(a);
	put.mockRejectedValueOnce(new Error("no delivery"));
	expect((await upload()).status).toBe(503);
	vi.setSystemTime(now + 14_999);
	await evictDurableObject(account(a));
	expect(await (await upload(second, "next")).json()).toMatchObject({
		error: "MediaBusy",
	});
	vi.setSystemTime(now + 15_000);
	expect((await upload(second, "next")).status).toBe(200);
	expect(await state(a)).toMatchObject({
		usedBytes: png.length + second.length,
		usedObjects: 2,
		stages: [{ intent: "draft" }, { intent: "next" }],
	});
	expect((await upload()).status).toBe(200);
	expect(put.mock.calls[2]![0]).toBe(put.mock.calls[0]![0]);
});

it("charges before a late PUT and protects the writer during grace", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const { put, storage, remove } = observe();
	const a = row(8, storage);
	const { upload } = await client(a);
	let during, collection;
	put.mockImplementationOnce(async (...args) => {
		vi.setSystemTime(Date.now() + 2 * day);
		collection = await collectMemberMedia(a);
		during = await state(a);
		return bucket.put(...args);
	});
	const res = await upload();
	expect(during).toMatchObject({
		files: [{ state: "writing" }],
		usedObjects: 1,
		usedBytes: png.length,
		stages: [{ intent: "draft" }],
	});
	expect(collection).toEqual({ deleted: 0, failed: 0 });
	expect(remove).not.toHaveBeenCalled();
	expect(res.status).toBe(401);
	expect(await state(a)).toMatchObject({
		files: [{ state: "ready" }],
		usedObjects: 1,
	});
});

it("admits one of two uploads racing for the last object and isolates exhaustion", async () => {
	const { put, storage } = observe();
	const a = row(96, storage),
		b = row(10, storage);
	const { upload } = await client(a);
	a.MEDIA.limits.maxObjects = 1;
	a.MEDIA.limits.maxBytes = "unlimited";
	const replies = await Promise.all([upload(), upload(second, "second")]);
	expect(replies.filter((r) => r.ok)).toHaveLength(1);
	const loser = replies[0]!.ok ? second : png;
	expect((await upload(loser, "third")).status).toBe(429);
	expect(put).toHaveBeenCalledTimes(1);
	expect((await state(a)).usedObjects).toBe(1);
	expect((await (await client(b)).upload(loser)).status).toBe(200);
});

it("raises the file count on a running account", async () => {
	const a = row(9);
	const { upload } = await client(a);
	expect((await upload()).status).toBe(200);
	expect((await upload(second, "next")).status).toBe(429);
	a.MEDIA.limits.maxObjects = 2;
	expect((await upload(second, "next")).status).toBe(200);
	expect((await state(a)).usedObjects).toBe(2);
});

it("charges overlapping uploads against the last available bytes", async () => {
	const a = row(105);
	const { upload } = await client(a);
	a.MEDIA.limits.maxBytes = png.length + second.length - 1;
	a.MEDIA.limits.maxObjects = "unlimited";
	// Both pass the initial grant check. Let one settle so the writer lock
	// cannot mask an incorrect check against stale usage in the slower request.
	let winner;
	const stream = new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				winner = await upload(second, "winner");
				controller.enqueue(png);
				controller.close();
			},
		},
		{ highWaterMark: 0 },
	);
	const slow = await upload(png, "slow", a, stream);
	expect(winner).toMatchObject({ status: 200 });
	expect(slow.status).toBe(429);
	expect(await state(a)).toMatchObject({
		usedBytes: second.length,
		usedObjects: 1,
	});
});

it("lowers the byte allowance on a running account and accepts a charged retry", async () => {
	const { put, storage } = observe();
	const a = row(97, storage);
	const { upload } = await client(a);
	expect((await upload()).status).toBe(200);
	a.MEDIA.limits.maxBytes = 1;
	expect((await upload(second, "next")).status).toBe(429);
	expect((await upload()).status).toBe(200);
	expect(put).toHaveBeenCalledTimes(1);
	a.MEDIA.limits.maxBytes = png.length + second.length;
	expect((await upload(second, "next")).status).toBe(200);
	a.MEDIA.limits.maxObjects = 1;
	a.MEDIA.limits.maxBytes = "unlimited";
	expect((await upload(jpg, "last")).status).toBe(429);
	expect((await upload(second, "next")).status).toBe(200);
});

it("keeps each request's allowance through a concurrent change and settlement", async () => {
	const { put, storage } = observe();
	const a = row(98, storage);
	const { upload } = await client(a);
	let other, during;
	const stream = new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				// The outer request has already confirmed its directory snapshot.
				a.MEDIA.limits.maxBytes = 1;
				other = await upload(second, "other");
				controller.enqueue(png);
				controller.close();
			},
		},
		{ highWaterMark: 0 },
	);
	put.mockImplementationOnce(async (...args) => {
		during = await readMemberMediaUsage(a);
		return bucket.put(...args);
	});
	expect((await upload(png, "first", a, stream)).status).toBe(200);
	expect(other).toMatchObject({ status: 429 });
	expect(during).toEqual({
		usedBytes: png.length,
		usedObjects: 1,
		activeStages: 1,
		pendingDeletes: 0,
	});
	expect((await state(a)).files).toMatchObject([{ state: "ready" }]);
});

it("rejects client quota overrides in the upload URL and headers", async () => {
	const a = row(99);
	expect((await (await client(a)).upload(second, "prior")).status).toBe(200);
	const flow = await approval(a, identity(), scoped);
	await flow.register();
	const tokens = await flow.exchange();
	const cid = await pictureCid(png);
	for (const field of ["maxBytes", "maxObjects"] as const) {
		const limits = { ...a.MEDIA.limits, [field]: 1 };
		const res = await flow.resource(
			tokens,
			path + "?maxBytes=unlimited&maxObjects=unlimited",
			{
				...a,
				MEDIA: { ...a.MEDIA, limits },
				MEDIA_APPROVAL: { cid, intent: "draft" },
			},
			undefined,
			undefined,
			{
				data: png,
				type: "image/png",
				headers: { "X-Max-Bytes": "unlimited", "X-Max-Objects": "unlimited" },
			},
		);
		expect(res.status, field).toBe(429);
		expect(await res.json()).toMatchObject({ error: "MediaQuota" });
	}
	expect((await state(a)).usedObjects).toBe(1);
});

it("counts unlimited usage through expiry, failed deletion and collection", async () => {
	const at = clock();
	const { storage, remove, get } = observe();
	const a = row(100, storage);
	const { upload } = await client(a);
	a.MEDIA.limits.maxBytes = a.MEDIA.limits.maxObjects = "unlimited";
	const empty = {
		usedBytes: 0,
		usedObjects: 0,
		activeStages: 0,
		pendingDeletes: 0,
	};
	const initial = await readMemberMediaUsage(a);
	expect(initial).toEqual(empty);
	expect(Symbol.dispose in initial).toBe(false);
	expect((await upload()).status).toBe(200);
	expect((await upload(png, "another")).status).toBe(200);
	const charged = { ...empty, usedBytes: png.length, usedObjects: 1 };
	expect(await readMemberMediaUsage(a)).toEqual({
		...charged,
		activeStages: 2,
	});
	at(1);
	expect(await readMemberMediaUsage(a)).toEqual(charged);
	expect((await state(a)).stages).toHaveLength(2);
	a.MEDIA.limits.maxBytes = 1;
	at(3);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	remove.mockRejectedValueOnce(new Error("lost answer"));
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 1 });
	expect(await readMemberMediaUsage(a)).toEqual({
		...charged,
		pendingDeletes: 1,
	});
	expect(await collectMemberMedia(a)).toEqual({ deleted: 1, failed: 0 });
	expect(await readMemberMediaUsage(a)).toEqual(empty);
	expect(get).toHaveBeenCalledTimes(1);
});

it.each(["usedBytes", "usedObjects"] as const)(
	"keeps unlimited %s within safe integers",
	async (counter) => {
		const a = row(counter === "usedBytes" ? 101 : 102);
		const { upload } = await client(a);
		a.MEDIA.limits.maxBytes = a.MEDIA.limits.maxObjects = "unlimited";
		await runInDurableObject(account(a), async (_, ctx) => {
			ctx.storage.sql.exec(
				"UPDATE member_media SET " + counter + "=? WHERE id=1",
				Number.MAX_SAFE_INTEGER - (counter === "usedBytes" ? png.length : 1),
			);
		});
		expect((await upload()).status).toBe(200);
		expect((await upload(second, "next")).status).toBe(429);
		expect((await readMemberMediaUsage(a))[counter]).toBe(
			Number.MAX_SAFE_INTEGER,
		);
		expect((await state(a)).files).toHaveLength(1);
	},
);

it("rejects a failed usage read instead of reporting an empty account", async () => {
	const a = row(103);
	expect((await (await client(a)).upload()).status).toBe(200);
	await expect(
		readMemberMediaUsage({ ...a, MEDIA: undefined }),
	).rejects.toThrow();
	await runInDurableObject(account(a), async (_, ctx) => {
		ctx.storage.sql.exec(
			"ALTER TABLE member_stage RENAME TO unavailable_stages",
		);
	});
	try {
		await expect(readMemberMediaUsage(a)).rejects.toThrow();
	} finally {
		await runInDurableObject(account(a), async (_, ctx) => {
			ctx.storage.sql.exec(
				"ALTER TABLE unavailable_stages RENAME TO member_stage",
			);
		});
	}
	expect((await readMemberMediaUsage(a)).usedBytes).toBe(png.length);
});

it("applies the byte ceiling independently of the object count", async () => {
	const a = row(24);
	const { upload } = await client(a);
	expect((await upload()).status).toBe(200);
	expect((await upload(second, "next")).status).toBe(429);
	expect(await state(a)).toMatchObject({
		usedBytes: png.length,
		usedObjects: 1,
	});
});

it("keeps existing files when the allowance drops below usage after eviction", async () => {
	const a = row(16);
	const { upload } = await client(a);
	expect((await upload()).status).toBe(200);
	await runInDurableObject(account(a), async (_, ctx) => {
		ctx.storage.kv.put("lower", true);
	});
	await evictDurableObject(account(a));
	a.MEDIA.limits.maxBytes = 1;
	expect((await upload(second, "second")).status).toBe(429);
	expect((await upload()).status).toBe(200);
	expect(await state(a)).toMatchObject({
		usedBytes: png.length,
		usedObjects: 1,
	});
});

it("fails closed on missing media configuration after files exist", async () => {
	const a = row(17);
	const { upload } = await client(a);
	expect((await upload()).status).toBe(200);
	await evictDurableObject(account(a));
	const absent = { ...a, MEDIA: undefined };
	expect((await call(absent)).status).toBe(503);
	await runInDurableObject(account(a), async (_, ctx) => {
		await expect(initializeMember(ctx, absent)).rejects.toThrow(
			"owner conflict",
		);
		// An older handle update may have dropped the placement from KV.
		const owner = ctx.storage.kv.get<{ placement?: unknown }>("den:member:v1")!;
		delete owner.placement;
		ctx.storage.kv.put("den:member:v1", owner);
		await expect(initializeMember(ctx, absent)).rejects.toThrow(
			"owner conflict",
		);
		await initializeMember(ctx, a);
	});
	expect((await upload()).status).toBe(200);
});

function clock() {
	vi.useFakeTimers({ toFake: ["Date"] });
	const start = Date.now();
	return (days: number) => vi.setSystemTime(start + days * day);
}

function alarmTime(member: MemberEnv) {
	return runInDurableObject(account(member), async (_, ctx) =>
		ctx.storage.getAlarm(),
	);
}

function deadlines(member: MemberEnv) {
	return runInDurableObject(account(member), async (_, ctx) =>
		ctx.storage.sql
			.exec(
				"SELECT everReferenced,due,expires FROM member_file LEFT JOIN member_stage USING(cid) ORDER BY expires",
			)
			.toArray(),
	);
}

it("collects an unpublished picture at the draft deadline and never earlier", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const start = Date.now();
	const { storage, remove } = observe();
	const a = row(186, storage);
	expect((await (await client(a)).upload()).status).toBe(200);
	vi.setSystemTime(start + hour - 1);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	expect(remove).not.toHaveBeenCalled();
	vi.setSystemTime(start + hour);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 1, failed: 0 });
	expect(remove).toHaveBeenCalledTimes(1);
});

it("renews the full draft lifetime and uses the later of two stages", async () => {
	clock();
	const start = Date.now();
	const a = row(187);
	const { upload } = await client(a);
	expect((await upload()).status).toBe(200);
	vi.setSystemTime(start + 1000);
	expect((await upload()).status).toBe(200);
	vi.setSystemTime(start + 2000);
	expect((await upload(png, "other")).status).toBe(200);
	const last = start + hour + 2000;
	expect(await alarmTime(a)).toBe(last - 1000);
	expect(await deadlines(a)).toEqual([
		{ everReferenced: 0, expires: last - 1000, due: last },
		{ everReferenced: 0, expires: last, due: last },
	]);
	vi.setSystemTime(last - 1000);
	expect(await runDurableObjectAlarm(account(a))).toBe(true);
	expect((await readMemberMediaUsage(a)).activeStages).toBe(1);
	expect(await alarmTime(a)).toBe(last);
	vi.setSystemTime(last);
	expect((await collectMemberMedia(a)).deleted).toBe(1);
});

it("migrates unknown file history without shortening a renewed stage", async () => {
	clock();
	const start = Date.now();
	const a = row(188);
	const { upload } = await client(a);
	expect((await upload()).status).toBe(200);
	// Recreate the populated pre-upgrade schema and its original deadlines.
	await runInDurableObject(account(a), async (_, ctx) => {
		ctx.storage.sql.exec(`DROP TRIGGER member_first_reference;
			ALTER TABLE member_file DROP COLUMN everReferenced;`);
		ctx.storage.sql.exec("UPDATE member_file SET due=?", start + 3 * day);
		ctx.storage.sql.exec("UPDATE member_stage SET expires=?", start + day);
	});
	await evictDurableObject(account(a));
	expect((await readMemberMediaUsage(a)).usedObjects).toBe(1);
	expect(await deadlines(a)).toEqual([
		{ everReferenced: null, due: start + 3 * day, expires: start + day },
	]);
	vi.setSystemTime(start + 1000);
	expect((await upload()).status).toBe(200);
	expect(await deadlines(a)).toEqual([
		{
			everReferenced: null,
			due: start + 1000 + 3 * day,
			expires: start + 1000 + day,
		},
	]);
	vi.setSystemTime(start + 3 * day);
	expect((await collectMemberMedia(a)).deleted).toBe(0);
	vi.setSystemTime(start + 3 * day + 1000);
	expect((await collectMemberMedia(a)).deleted).toBe(1);
});

it("wakes at the first draft deadline and returns to daily cleanup when empty", async () => {
	clock();
	const a = row(189);
	const { upload } = await client(a);
	expect(await alarmTime(a)).toBe(Date.now() + day);
	vi.setSystemTime(Date.now() + 5000);
	expect((await upload()).status).toBe(200);
	const end = Date.now() + hour;
	expect(await alarmTime(a)).toBe(end);
	vi.setSystemTime(end);
	expect(await runDurableObjectAlarm(account(a))).toBe(true);
	expect((await state(a)).files).toHaveLength(0);
	expect(await alarmTime(a)).toBe(end + day);
});

it("finds the next deadline without reading every published picture", async () => {
	clock();
	const a = row(201);
	expect((await (await client(a)).upload()).status).toBe(200);
	const end = Date.now() + hour;
	const { next, read } = await runInDurableObject(
		account(a),
		async (_, ctx) => {
			const sql = ctx.storage.sql;
			sql.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<400)
				INSERT INTO member_file(cid,incarnation,size,mime,state,everReferenced)
				SELECT 'published-'||i,'published-'||i,1,'image/png','ready',1 FROM n`);
			const cursors: Array<{ rowsRead: number }> = [];
			const counted = {
				exec(query: string, ...values: number[]) {
					const cursor = sql.exec(query, ...values);
					cursors.push(cursor);
					return cursor;
				},
			} as unknown as SqlStorage;
			const next = nextMediaAlarm(counted, Date.now() + day);
			return {
				next,
				read: cursors.reduce((sum, { rowsRead }) => sum + rowsRead, 0),
			};
		},
	);
	expect(next).toBe(end);
	expect(read).toBeGreaterThan(0);
	expect(read).toBeLessThan(40);
});

it("drains a stopped account one batch per alarm and releases all charges", async () => {
	const at = clock();
	const a = row(190);
	const { upload } = await client(a);
	for (const [i, bytes] of [png, second, jpg].entries())
		expect((await upload(bytes, "draft-" + i)).status).toBe(200);
	await evictDurableObject(account(a));
	at(5);
	for (const left of [2, 1, 0]) {
		expect(await runDurableObjectAlarm(account(a))).toBe(true);
		const current = await state(a);
		expect(current.stages).toHaveLength(left);
		expect(current.files).toHaveLength(left);
		expect(current.usedObjects).toBe(left);
		const next = await alarmTime(a);
		expect(next).toBeGreaterThan(Date.now());
		if (left) expect(next).toBeLessThanOrEqual(Date.now() + 1000);
		else expect(next).toBe(Date.now() + day);
		vi.setSystemTime(next!);
	}
	expect(await readMemberMediaUsage(a)).toEqual({
		usedBytes: 0,
		usedObjects: 0,
		activeStages: 0,
		pendingDeletes: 0,
	});
});

it("waits while paused and wakes for overdue work on resume", async () => {
	const at = clock();
	const a = row(199);
	expect((await (await client(a)).upload()).status).toBe(200);
	using repo = await account(a).repo();
	await repo.deactivateAccount();
	at(4);
	expect(await runDurableObjectAlarm(account(a))).toBe(true);
	expect((await state(a)).files).toHaveLength(1);
	expect(await alarmTime(a)).toBe(Date.now() + day);
	await repo.activateAccount();
	expect(await alarmTime(a)).toBe(Date.now() + 1000);
	vi.setSystemTime(Date.now() + 1000);
	expect(await runDurableObjectAlarm(account(a))).toBe(true);
	expect((await state(a)).files).toHaveLength(0);
});

it("alarms for a failed upload and waits for the write lease before deleting", async () => {
	clock();
	const { storage, put } = observe();
	const a = row(200, storage);
	put.mockRejectedValueOnce(new Error("lost write"));
	expect((await (await client(a)).upload()).status).toBe(503);
	const end = Date.now() + hour;
	expect(await alarmTime(a)).toBe(end);
	vi.setSystemTime(end - 1000);
	const { upload } = await client(a);
	let wake;
	put.mockImplementationOnce(async () => {
		vi.setSystemTime(end);
		await runDurableObjectAlarm(account(a));
		wake = await alarmTime(a);
		throw new Error("interrupted retry");
	});
	expect((await upload()).status).toBe(503);
	expect((await state(a)).files).toHaveLength(1);
	expect(wake).toBe(end + 14_000);
	vi.setSystemTime(end + 14_000);
	expect(await runDurableObjectAlarm(account(a))).toBe(true);
	expect((await state(a)).files).toHaveLength(0);
});

it("finishes a claimed draft after eviction before physical deletion", async () => {
	clock();
	const { storage, put } = observe();
	const a = row(191, storage);
	expect((await (await client(a)).upload()).status).toBe(200);
	const key = put.mock.calls[0]![0];
	vi.setSystemTime(Date.now() + hour);
	{
		using ledger = await mediaStore(await bindMember(a));
		const [file] = await ledger.inventory();
		expect(await ledger.claim(file!)).toBe(true);
	}
	await evictDurableObject(account(a));
	expect(await bucket.head(key)).not.toBeNull();
	expect(await readMemberMediaUsage(a)).toEqual({
		usedBytes: png.length,
		usedObjects: 1,
		activeStages: 0,
		pendingDeletes: 1,
	});
	expect(await runDurableObjectAlarm(account(a))).toBe(true);
	expect(await bucket.head(key)).toBeNull();
	expect(await readMemberMediaUsage(a)).toEqual({
		usedBytes: 0,
		usedObjects: 0,
		activeStages: 0,
		pendingDeletes: 0,
	});
});

it("keeps the daily alarm and original stage plus grace without draft seconds", async () => {
	const at = clock();
	const start = Date.now();
	const a = row(106);
	expect((await (await client(a)).upload()).status).toBe(200);
	expect(await deadlines(a)).toEqual([
		{ everReferenced: 0, expires: start + day, due: start + 3 * day },
	]);
	expect(await alarmTime(a)).toBe(start + day);
	at(3);
	expect(await runDurableObjectAlarm(account(a))).toBe(true);
	expect(await alarmTime(a)).toBe(start + 4 * day);
	expect((await state(a)).stages).toHaveLength(1);
	expect((await collectMemberMedia(a)).deleted).toBe(1);
});

it("ends the stage with the file even at the three-day ceiling", async () => {
	const at = clock();
	const end = Date.now() + 3 * day;
	const a = row(204);
	expect((await (await client(a)).upload()).status).toBe(200);
	expect(await deadlines(a)).toEqual([
		{ everReferenced: 0, expires: end, due: end },
	]);
	at(3);
	expect((await collectMemberMedia(a)).deleted).toBe(1);
});

it("expires one stage and collects at most one settled file after grace", async () => {
	const at = clock();
	const { storage, remove } = observe();
	const a = row(18, storage);
	const { upload } = await client(a);
	expect((await upload()).status).toBe(200);
	expect((await upload(second, "other")).status).toBe(200);
	at(1);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	expect((await state(a)).stages).toHaveLength(1);
	at(2.99);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	expect(remove).not.toHaveBeenCalled();
	at(3);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 1, failed: 0 });
	expect((await state(a)).usedObjects).toBe(1);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 1, failed: 0 });
	expect(await state(a)).toMatchObject({
		usedObjects: 0,
		usedBytes: 0,
		files: [],
		stages: [],
	});
});

it("collects missing and damaged files without reading either object", async () => {
	const at = clock();
	const { storage, get, put, remove } = observe();
	const a = row(37, storage);
	const { upload } = await client(a);
	expect((await upload()).status).toBe(200);
	expect((await upload(second, "next")).status).toBe(200);
	await bucket.delete(put.mock.calls[0]![0]);
	await bucket.put(put.mock.calls[1]![0], new Uint8Array(second.length));
	at(4);
	const first = await collectMemberMedia(a);
	expect(get).not.toHaveBeenCalled();
	expect(first).toEqual({ deleted: 1, failed: 0 });
	expect(await collectMemberMedia(a)).toEqual({ deleted: 1, failed: 0 });
	expect(get).not.toHaveBeenCalled();
	expect(remove).toHaveBeenCalledTimes(2);
	expect(await state(a)).toMatchObject({ usedObjects: 0, usedBytes: 0 });
});

it("never authorizes a delete after a failed inventory read", async () => {
	const at = clock();
	const { storage, remove } = observe();
	const a = row(19, storage);
	expect((await (await client(a)).upload()).status).toBe(200);
	at(4);
	await runInDurableObject(account(a), async (_, ctx) => {
		ctx.storage.sql.exec("ALTER TABLE record_blob RENAME TO unavailable_refs");
	});
	try {
		await expect(collectMemberMedia(a)).rejects.toThrow();
		expect(remove).not.toHaveBeenCalled();
		expect(await state(a)).toMatchObject({
			usedObjects: 1,
			stages: [{ intent: "draft" }],
		});
	} finally {
		await runInDurableObject(account(a), async (_, ctx) => {
			ctx.storage.sql.exec(
				"ALTER TABLE unavailable_refs RENAME TO record_blob",
			);
		});
	}
});

it("keeps the charge until a failed delete is confirmed on retry", async () => {
	const at = clock();
	const { storage, remove } = observe();
	const a = row(20, storage);
	expect((await (await client(a)).upload()).status).toBe(200);
	at(4);
	remove.mockRejectedValueOnce(new Error("try later"));
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 1 });
	expect(await state(a)).toMatchObject({
		usedObjects: 1,
		usedBytes: png.length,
		files: [{ state: "deleting" }],
	});
	expect((await (await client(a)).upload()).status).toBe(409);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 1, failed: 0 });
	expect(remove.mock.calls[1]).toEqual(remove.mock.calls[0]);
	expect(await state(a)).toMatchObject({ usedObjects: 0, usedBytes: 0 });
});

it("keeps a renewed draft and rechecks references before deletion", async () => {
	const at = clock();
	const { storage, remove } = observe();
	const a = row(21, storage);
	expect((await (await client(a)).upload()).status).toBe(200);
	at(2.5);
	expect((await (await client(a)).upload()).status).toBe(200);
	at(3);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	expect((await state(a)).stages).toHaveLength(1);
	at(6);
	using ledger = await mediaStore(await bindMember(a));
	const files = await ledger.inventory();
	expect(files).toHaveLength(1);
	await runInDurableObject(account(a), async (_, ctx) => {
		ctx.storage.sql.exec(
			"INSERT INTO record_blob(recordUri,blobCid) SELECT 'draft',cid FROM member_file",
		);
	});
	expect(await ledger.claim(files[0]!)).toBe(false);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	expect(remove).not.toHaveBeenCalled();
	expect((await state(a)).usedObjects).toBe(1);
});

it("preserves charges and stops collection after an older writer changes the head", async () => {
	const at = clock();
	const a = row(22);
	using repo = await account(a).repo();
	await repo.getStatus();
	expect((await (await client(a)).upload()).status).toBe(200);
	await runInDurableObject(account(a), async (_, ctx) => {
		ctx.storage.sql.exec("UPDATE repo_state SET root_cid=root_cid WHERE id=1");
	});
	await expect(
		Promise.resolve(
			repo.putRecord("invalid.example.text", "two", { text: "again" }),
		),
	).rejects.toThrow("MediaPublicationClosed");
	at(4);
	expect(await collectMemberMedia(a)).toEqual({ deleted: 0, failed: 0 });
	expect(await state(a)).toMatchObject({
		phase: "closed",
		usedObjects: 1,
		stages: [{ intent: "draft" }],
	});
	expect((await (await client(a)).upload()).status).toBe(409);
});

it("refuses writes without a live grant and keeps staged files private", async () => {
	const a = row(23);
	const { blob } = await (
		await (await client(a)).upload()
	).json<{ blob: { ref: { $link: string } } }>();
	const cid = blob.ref.$link;
	const { DID: repo } = a;
	const collection = "invalid.example.picture";
	const record = { $type: collection, nested: [{ file: blob }] };
	const headers = {
		Authorization: "Bearer " + a.AUTH_TOKEN,
		"Content-Type": "application/json",
	};
	const write = async (name: string, body: object) => {
		const result = await call(a, "/xrpc/com.atproto.repo." + name, {
			method: "POST",
			headers,
			body: JSON.stringify({ repo, ...body }),
		});
		expect([400, 401]).toContain(result.status);
		expect(["InvalidGrant", "InvalidRecord"]).toContain(
			(await result.json<{ error: string }>()).error,
		);
	};
	const writes = [
		{
			collection,
			$type: "com.atproto.repo.applyWrites#create",
			rkey: "one",
			value: { text: "safe" },
		},
		{
			collection,
			$type: "com.atproto.repo.applyWrites#update",
			rkey: "one",
			value: record,
		},
	];
	for (const validate of [undefined, false]) {
		await write("createRecord", { collection, record, validate });
		await write("putRecord", { collection, record, validate, rkey: "self" });
		await write("applyWrites", { writes, validate });
	}
	for (const file of [
		{ $type: "blob" },
		{ cid, mimeType: "image/png" },
		{ $link: cid },
	])
		await write("createRecord", {
			collection,
			record: { file },
			validate: false,
		});
	using facet = await account(a).repo();
	await expect(
		Promise.resolve(facet.createRecord(collection, "one", record)),
	).rejects.toThrow("MediaPublicationClosed");
	await expect(
		Promise.resolve(facet.putRecord(collection, "two", record)),
	).rejects.toThrow("MediaPublicationClosed");
	await expect(Promise.resolve(facet.applyWrites(writes))).rejects.toThrow(
		"MediaPublicationClosed",
	);
	expect(await facet.countRecords()).toBe(0);
	const get = await call(
		a,
		"/xrpc/com.atproto.sync.getBlob?did=" + repo + "&cid=" + cid,
	);
	expect(get.status).toBe(404);
	expect(await get.text()).toBe("");
	const list = await call(a, "/xrpc/com.atproto.sync.listBlobs?did=" + repo);
	expect(await list.json()).toEqual({ cids: [] });
	for (const res of [get, list])
		expect(res.headers.get("Cache-Control")).toBe("no-store");
});

it("rejects a picture import before replacing the destination", async () => {
	const a = row(25);
	const source = rows[1]!;
	const collection = "invalid.example.photo";
	const file = {
		$type: "blob",
		ref: { $link: await pictureCid(png) },
		size: png.length,
		mimeType: "image/png",
	};
	const { Repo, MemoryBlockstore, blocksToCarFile, WriteOpAction } =
		await import("@atproto/repo");
	const { jsonToLex } = await import("@atproto/lex-json");
	const store = new MemoryBlockstore();
	const repo = await Repo.create(
		store,
		a.DID,
		await getSigningKeypair(source),
		[
			{
				action: WriteOpAction.Create,
				collection,
				rkey: "one",
				record: jsonToLex({ $type: collection, file }) as Record<
					string,
					unknown
				>,
			},
		],
	);
	const car = await blocksToCarFile(repo.cid, store.blocks);
	using dest = await account(a).repo();
	const before = await dest.getStatus();
	await dest.deactivateAccount();
	const res = await call(a, "/xrpc/com.atproto.repo.importRepo", {
		method: "POST",
		headers: {
			Authorization: "Bearer " + a.AUTH_TOKEN,
			"Content-Type": "application/vnd.ipld.car",
		},
		body: car,
	});
	expect(res.status).toBe(400);
	expect(await res.json()).toMatchObject({ error: "MediaPublicationClosed" });
	expect(await dest.getStatus()).toEqual(before);
});

it("keeps standalone staging and an unconfigured member unchanged", async () => {
	const a = rows[5]!;
	const init = {
		method: "POST",
		headers: {
			"Content-Type": "application/octet-stream",
			Authorization: "Bearer " + a.AUTH_TOKEN,
		},
		body: new Uint8Array([8, 7, 6, 5]),
	};
	expect((await call(a, path, init)).status).toBe(503);
	const standalone = await worker.fetch(
		new Request("https://standalone.invalid" + path, {
			...init,
			headers: { ...init.headers, Authorization: "Bearer " + env.AUTH_TOKEN },
		}),
		env,
	);
	expect(standalone.status).toBe(200);
	const cid = await pictureCid(init.body);
	expect(await standalone.json()).toEqual({
		blob: {
			$type: "blob",
			ref: { $link: cid },
			size: 4,
			mimeType: "application/octet-stream",
		},
	});
	expect(await bucket.head(env.DID + "/staged/" + cid)).not.toBeNull();
	expect(await bucket.head(env.DID + "/" + cid)).toBeNull();
});

it("checks the retry bytes before renewing and enforces the stage count", async () => {
	const { storage, get, put } = observe();
	const a = row(26, storage);
	const { upload } = await client(a);
	expect((await upload()).status).toBe(200);
	get.mockResolvedValueOnce({
		size: png.length,
		body: new Response(new Uint8Array(png.length)).body,
	} as R2ObjectBody);
	expect((await upload(png, "second")).status).toBe(503);
	expect((await state(a)).stages).toHaveLength(1);
	for (const draft of ["second", "third", "fourth"])
		expect((await upload(png, draft)).status).toBe(200);
	expect((await upload(png, "fifth")).status).toBe(429);
	expect(put).toHaveBeenCalledTimes(1);
	expect((await state(a)).stages).toHaveLength(4);
});

it.each(["before", "after"])(
	"verifies a timed-out PUT arriving %s its retry",
	async (arrival) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const { storage, put } = observe();
		const a = row(arrival === "before" ? 27 : 31, storage);
		const { upload } = await client(a);
		let finish!: () => void;
		const late = new Promise<void>((resolve) => {
			finish = resolve;
		});
		let start!: () => void;
		const started = new Promise<void>((resolve) => {
			start = resolve;
		});
		let lostCondition = false;
		let done!: () => void;
		const stored = new Promise<void>((resolve) => {
			done = resolve;
		});
		put.mockImplementationOnce(async (...args) => {
			start();
			await late;
			const result = await bucket.put(...args);
			lostCondition = result === null;
			done();
			return result;
		});
		const pending = upload();
		await started;
		await vi.advanceTimersByTimeAsync(10_000);
		const res = await pending;
		expect(res.status).toBe(503);
		if (arrival === "before") {
			finish();
			await stored;
		}
		expect(await state(a)).toMatchObject({
			usedObjects: 1,
			files: [{ state: "writing" }],
		});
		const retry = await upload();
		if (arrival === "after") {
			finish();
			await stored;
		}
		expect(retry.status).toBe(200);
		expect(put).toHaveBeenCalledTimes(arrival === "before" ? 1 : 2);
		expect(lostCondition).toBe(arrival === "after");
		expect((await upload()).status).toBe(200);
		expect(await state(a)).toMatchObject({
			usedObjects: 1,
			files: [{ state: "ready" }],
		});
	},
);

it("never opens an existing repository by enabling the option", async () => {
	const a = row(28);
	await runInDurableObject(account(a), async (_, ctx) => {
		const { SqliteRepoStorage } = await import("../src/repo/storage");
		const legacy = new SqliteRepoStorage(ctx.storage);
		legacy.initSchema();
		ctx.storage.sql.exec(
			"UPDATE repo_state SET root_cid='old',rev='previous' WHERE id=1",
		);
	});
	expect((await (await client(a)).upload()).status).toBe(409);
	expect((await state(a)).phase).toBe("closed");
});

it("verifies the winner when the object appears between GET and conditional PUT", async () => {
	const { storage, get, put } = observe();
	const a = row(32, storage);
	const { upload } = await client(a);
	put.mockRejectedValueOnce(new Error("lost write"));
	expect((await upload()).status).toBe(503);
	get.mockImplementationOnce(async (key) => {
		await bucket.put(key, png);
		return null;
	});
	const retry = await upload();
	expect(retry.status).toBe(200);
	expect(get).toHaveBeenCalledTimes(2);
	expect(put).toHaveBeenCalledTimes(2);
	expect(put.mock.calls[1]).toEqual(put.mock.calls[0]);
	expect(await state(a)).toMatchObject({
		usedObjects: 1,
		usedBytes: png.length,
		files: [{ state: "ready" }],
	});
});

it("does not certify different bytes on a lost PUT condition", async () => {
	const { storage, get, put } = observe();
	const a = row(38, storage);
	const { upload } = await client(a);
	put.mockRejectedValueOnce(new Error("lost write"));
	expect((await upload()).status).toBe(503);
	get.mockImplementationOnce(async (key) => {
		await bucket.put(key, new Uint8Array(png.length));
		return null;
	});
	expect((await upload()).status).toBe(503);
	expect(get).toHaveBeenCalledTimes(2);
	expect(put).toHaveBeenCalledTimes(2);
	expect(await state(a)).toMatchObject({
		usedObjects: 1,
		files: [{ state: "writing" }],
	});
});

it("refuses a repair if the grant retired during the missing-object read", async () => {
	const { get, put, storage } = observe();
	const a = row(34, storage);
	const { upload, receipt } = await client(a);
	put.mockRejectedValueOnce(new Error("unconfirmed"));
	expect((await upload()).status).toBe(503);
	get.mockImplementationOnce(async () => {
		await retire(receipt, a);
		return null;
	});
	expect((await upload()).status).toBe(401);
	expect(put).toHaveBeenCalledTimes(1);
});

it("protects an active retry at collection time and renews its write window", async () => {
	const at = clock();
	const { put, storage, remove } = observe();
	const a = row(36, storage);
	put.mockRejectedValueOnce(new Error("unconfirmed"));
	expect((await (await client(a)).upload()).status).toBe(503);
	at(4);
	const { upload } = await client(a);
	let collection, other;
	put.mockImplementationOnce(async (...args) => {
		collection = await collectMemberMedia(a);
		other = (await upload(second, "other")).status;
		return bucket.put(...args);
	});
	expect((await upload()).status).toBe(200);
	expect(collection).toEqual({ deleted: 0, failed: 0 });
	expect(other).toBe(409);
	expect(remove).not.toHaveBeenCalled();
	expect(await state(a)).toMatchObject({
		usedObjects: 1,
		files: [{ state: "ready" }],
	});
});

it("does not recreate a collected incarnation after a delayed missing-object read", async () => {
	const at = clock();
	const { get, put, storage } = observe();
	const a = row(39, storage);
	put.mockRejectedValueOnce(new Error("unconfirmed"));
	expect((await (await client(a)).upload()).status).toBe(503);
	at(4);
	let collected;
	get.mockImplementationOnce(async () => {
		collected = await collectMemberMedia(a);
		return null;
	});
	const { upload } = await client(a);
	expect((await upload()).status).toBe(409);
	expect(collected).toEqual({ deleted: 1, failed: 0 });
	expect(put).toHaveBeenCalledTimes(1);
	expect(await state(a)).toMatchObject({ usedObjects: 0, usedBytes: 0 });
	expect((await upload()).status).toBe(200);
	expect(put.mock.calls[1]![0]).not.toBe(put.mock.calls[0]![0]);
});

it("releases the writer slot when an upload settles", async () => {
	const a = row(40);
	const { upload } = await client(a);
	expect((await upload()).status).toBe(200);
	await runInDurableObject(account(a), async (_, ctx) => {
		expect(
			ctx.storage.sql.exec("SELECT * FROM member_file").one(),
		).toMatchObject({ state: "ready", writeUntil: 0 });
	});
});

it("admits new stages at expiry without first running collection", async () => {
	const at = clock();
	const a = row(33);
	const { upload } = await client(a);
	for (const id of ["a", "b", "c", "d"])
		expect((await upload(png, id)).status).toBe(200);
	expect((await upload(second, "e")).status).toBe(429);
	at(1);
	const renewed = await client(a);
	expect((await renewed.upload(second, "e")).status).toBe(200);
	expect((await state(a)).stages).toHaveLength(5);
	for (const id of ["f", "g", "h"])
		expect((await renewed.upload(png, id)).status).toBe(200);
	expect((await renewed.upload(png, "a")).status).toBe(429);
	expect((await renewed.upload(png, "f")).status).toBe(200);
	expect(await state(a)).toMatchObject({
		usedObjects: 2,
		usedBytes: png.length + second.length,
	});
});

it("checks both forms of blob permission without widening the grant", async () => {
	const a = row(29);
	for (const scope of [
		"blob?accept=image%2Fpng",
		"blob?accept=image/png",
		"blob:image/png",
	]) {
		const { upload } = await client(a, "atproto transition:generic " + scope);
		expect((await upload(png)).status, scope).toBe(200);
		expect((await upload(jpg, "jpg")).status, scope).toBe(403);
	}
	expect(
		(await (await client(a, "atproto transition:generic")).upload()).status,
	).toBe(403);
});

// A 1565 × 1277 grayscale PNG. Its single IDAT uses 31 uncompressed
// DEFLATE blocks of zero-filled rows, including one filter byte per row.
function fullSizePng() {
	const bytes = new Uint8Array(2_000_000);
	bytes.set([
		137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 6, 29,
		0, 0, 4, 253, 8, 0, 0, 0, 0, 121, 70, 205, 1, 0, 30, 132, 71, 73, 68, 65,
		84, 120, 1,
	]);
	const view = new DataView(bytes.buffer);
	for (let offset = 43; offset < bytes.length - 20; ) {
		const count = Math.min(65535, bytes.length - 20 - offset - 5);
		bytes[offset] = Number(count < 65535);
		view.setUint16(offset + 1, count, true);
		view.setUint16(offset + 3, 65535 - count, true);
		offset += 5 + count;
	}
	// Adler-32, IDAT CRC and IEND.
	bytes.set(
		[
			133, 104, 0, 1, 53, 163, 164, 105, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66,
			96, 130,
		],
		bytes.length - 20,
	);
	return bytes;
}

function chunks(bytes: Uint8Array) {
	let offset = 0;
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			if (offset >= bytes.length) return controller.close();
			controller.enqueue(bytes.subarray(offset, offset + 4096));
			offset += 4096;
		},
	});
}

it("uses eight remote calls for a 2 MB upload and again on a 4 KB chunk retry", async () => {
	const bytes = fullSizePng();
	const { storage, get, put } = observe();
	const a = row(30, storage);
	const { upload } = await client(a);
	const methods = [
		"confirmMember",
		"authStore",
		"getTokenByAccess",
		"checkAndSaveNonce",
		"media",
		"check",
		"reserve",
		"settle",
	];
	const calls: string[] = [];
	const target = countedMember(a, calls);
	const first = await upload(bytes, "full", target, chunks(bytes));
	const initialCalls = calls.splice(0);
	get.mockImplementationOnce(async (key) => {
		const object = await bucket.get(key);
		if (!object) return null;
		return {
			size: object.size,
			body: chunks(new Uint8Array(await object.arrayBuffer())),
		} as R2ObjectBody;
	});
	const retry = await upload(bytes, "full", target, chunks(bytes));
	expect([first.status, retry.status]).toEqual([200, 200]);
	expect([initialCalls.length, calls.length]).toEqual([8, 8]);
	expect(initialCalls).toEqual(methods);
	expect(calls).toEqual(methods);
	expect(put).toHaveBeenCalledTimes(1);
	expect(get).toHaveBeenCalledTimes(1);
	expect(await retry.json()).toEqual(await first.json());
});
