import { it, expect } from "vitest";
import { env } from "./helpers";
import { evidenceMember, slots } from "./fixtures/pds-worker/members";
import { bindMember, getAccountDO } from "../src/account-routing";
import { BlobStore } from "../src/repo/blobs";

const [east, west] = slots(env).map(evidenceMember).slice(2, 4) as [
	ReturnType<typeof slots>[number],
	ReturnType<typeof slots>[number],
];
const post = "app.bsky.feed.post";
const record = (text: string) => ({
	$type: post,
	text,
	createdAt: "2026-12-01T00:00:00.000Z",
});

it("keeps identical record keys separate while one member leaves and returns", async () => {
	const [a, b] = await Promise.all([bindMember(east), bindMember(west)]);
	using first = await getAccountDO(a).repo();
	using second = await getAccountDO(b).repo();
	const ids = Array.from({ length: 12 }, (_, i) => "shared" + i);
	await Promise.all(
		ids.flatMap((id) => [
			first.createRecord(post, id, record("A" + id)),
			second.createRecord(post, id, record("B" + id)),
		]),
	);
	const check = async () => {
		await Promise.all(
			ids.map(async (id) => {
				const [x, y] = await Promise.all([
					first.getRecord(post, id),
					second.getRecord(post, id),
				]);
				expect(x?.record).toEqual(record("A" + id));
				expect(y?.record).toEqual(record("B" + id));
				expect(x?.cid).not.toBe(y?.cid);
			}),
		);
	};
	await check();
	const head = await first.getStatus();
	await Promise.all([
		first.deactivateAccount(),
		check(),
		second.createRecord(post, "extra", record("Only B")),
	]);
	expect(await first.getActive()).toBe(false);
	expect(await second.getActive()).toBe(true);
	await expect(
		bindMember({ ...east, MEMBER: { ...east.MEMBER, active: false } }),
	).rejects.toThrow(/Invalid member/);
	await expect(
		Promise.resolve(first.createRecord(post, "extra", record("Paused"))),
	).rejects.toThrow(/deactivated|inactive/i);
	expect(await second.countRecords()).toBe(13);
	await first.activateAccount();
	using restored = await getAccountDO(await bindMember(east)).repo();
	expect(await restored.getStatus()).toEqual(head);
	expect(await restored.countRecords()).toBe(12);
	expect(await restored.getRecord(post, "extra")).toBeNull();
	await check();
});

it("keeps staging and promotion per DID even when content IDs match", async () => {
	await expect(bindMember({ ...east, BLOBS: env.BLOBS })).rejects.toThrow(
		/Invalid member/,
	);
	const a = new BlobStore(env.BLOBS!, east.DID),
		b = new BlobStore(env.BLOBS!, west.DID);
	const data = new TextEncoder().encode("shared synthetic bytes");
	const [x, y] = await Promise.all([
		a.putBlob(data, "text/plain"),
		b.putBlob(data, "text/plain"),
	]);
	expect(x).toEqual(y);
	const cid = x.ref.$link;
	await a.promoteBlob(cid);
	expect(await (await a.getBlob(cid))?.text()).toBe("shared synthetic bytes");
	expect(await b.getBlob(cid)).toBeNull();
	await b.promoteBlob(cid);
	await env.BLOBS!.delete(east.DID + "/" + cid);
	expect(await a.getBlob(cid)).toBeNull();
	expect(await (await b.getBlob(cid))?.text()).toBe("shared synthetic bytes");
});
