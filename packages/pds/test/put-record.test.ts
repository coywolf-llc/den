import { describe, it, expect } from "vitest";
import { env, worker } from "./helpers";
import { now as genTid } from "@atcute/tid";

const collection = "app.bsky.feed.post";

async function put(
	rkey: string,
	text: string,
	conditions: Record<string, unknown> = {},
) {
	return worker.fetch(
		new Request("http://pds.test/xrpc/com.atproto.repo.putRecord", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${env.AUTH_TOKEN}`,
			},
			body: JSON.stringify({
				repo: env.DID,
				collection,
				rkey,
				record: {
					$type: collection,
					text,
					createdAt: new Date().toISOString(),
				},
				...conditions,
			}),
		}),
		env,
	);
}

async function write(
	rkey: string,
	text: string,
	conditions?: Record<string, unknown>,
) {
	const res = await put(rkey, text, conditions);
	expect(res.status).toBe(200);
	return res.json<{ cid: string; commit: { cid: string } }>();
}

async function rejected(response: Response) {
	expect(response.status).toBe(400);
	expect(await response.json()).toMatchObject({ error: "InvalidSwap" });
}

const repo = () => env.ACCOUNT.get(env.ACCOUNT.idFromName("account")).repo();

describe("putRecord preconditions", () => {
	it("distinguishes no condition, create only, and a required existing CID", async () => {
		const key = genTid();
		const first = await write(key, "first", { swapRecord: null });
		await rejected(await put(key, "duplicate", { swapRecord: null }));
		await rejected(await put(genTid(), "missing", { swapRecord: first.cid }));
		const second = await write(key, "second", {
			swapRecord: first.cid,
			swapCommit: first.commit.cid,
		});
		await rejected(
			await put(key, "stale", {
				swapRecord: first.cid,
				swapCommit: second.commit.cid,
			}),
		);
		expect((await repo().getStatus()).head).toBe(second.commit.cid);
		expect((await repo().getRecord(collection, key))?.cid).toBe(second.cid);
		await write(key, "unconditional");
	});

	it("rejects an old repository head even if the record has not changed", async () => {
		const key = genTid();
		const first = await write(key, "first");
		const latest = await write(genTid(), "different record");
		await rejected(
			await put(key, "stale", {
				swapCommit: first.commit.cid,
				swapRecord: first.cid,
			}),
		);
		expect((await repo().getStatus()).head).toBe(latest.commit.cid);
		await write(key, "current", { swapCommit: latest.commit.cid });
	});

	it("allows exactly one competing update against the same record", async () => {
		const key = genTid();
		const first = await write(key, "first");
		const results = await Promise.all(
			["a", "b"].map((text) => put(key, text, { swapRecord: first.cid })),
		);
		expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
		await rejected(results.find((r) => r.status === 400)!);
		const winner = await results
			.find((r) => r.status === 200)!
			.json<{ cid: string }>();
		expect((await repo().getRecord(collection, key))?.cid).toBe(winner.cid);
	});

	it.each([
		{ swapCommit: null },
		{ swapRecord: false },
		{ swapRecord: "bad" },
		{ swapCommit: "bad" },
	])("rejects malformed conditions %j", async (conditions) => {
		const key = genTid();
		const res = await put(key, "bad", conditions);
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ error: "InvalidRequest" });
		expect(await repo().getRecord(collection, key)).toBeNull();
	});
});

async function change(operation: string, params: Record<string, unknown>) {
	return worker.fetch(
		new Request("http://pds.test/xrpc/com.atproto.repo." + operation, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${env.AUTH_TOKEN}`,
			},
			body: JSON.stringify({ repo: env.DID, ...params }),
		}),
		env,
	);
}
describe("conditional create, delete and batch writes", () => {
	it("checks the head and record before changing or deleting anything", async () => {
		const k = genTid(),
			another = genTid();
		const a = await write(k, "one");
		const b = await write(k, "two");
		const record = {
			$type: collection,
			text: "batch",
			createdAt: new Date().toISOString(),
		};
		const create = { collection, rkey: another, record };
		const del = { collection, rkey: k };
		const batch = {
			writes: [
				{
					$type: "com.atproto.repo.applyWrites#create",
					collection,
					rkey: genTid(),
					value: record,
				},
			],
		};
		for (const [op, body] of [
			["createRecord", create],
			["deleteRecord", del],
			["applyWrites", batch],
		] as const) {
			await rejected(await change(op, { ...body, swapCommit: a.commit.cid }));
			expect((await change(op, { ...body, swapCommit: 123 })).status).toBe(400);
		}
		await rejected(await change("deleteRecord", { ...del, swapRecord: a.cid }));
		await rejected(
			await change("deleteRecord", {
				...del,
				rkey: genTid(),
				swapRecord: b.cid,
			}),
		);
		expect(
			(await change("deleteRecord", { ...del, swapRecord: null })).status,
		).toBe(400);
		expect((await repo().getStatus()).head).toBe(b.commit.cid);
		const results = await Promise.all([
			change("createRecord", { ...create, swapCommit: b.commit.cid }),
			change("applyWrites", { ...batch, swapCommit: b.commit.cid }),
		]);
		expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
		await rejected(results.find((r) => r.status === 400)!);
		const current = await repo().getStatus();
		expect(
			(
				await change("deleteRecord", {
					...del,
					swapRecord: b.cid,
					swapCommit: current.head,
				})
			).status,
		).toBe(200);
		expect((await change("deleteRecord", del)).status).toBe(200);
	});
});
