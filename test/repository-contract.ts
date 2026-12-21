import { expect } from "vitest";

// Exercise the same HTTP contract in workerd and the local reference server.
// Only record and blob CIDs agree across accounts. Commit CIDs and URIs
// incorporate account-specific data and are checked on each server separately.
export async function checkRepository(
	origin: string,
	repo: string,
	token: string,
	send: (request: Request) => Promise<Response>,
) {
	const collection = "app.bsky.feed.post";
	const rkey = "3m2tdcgj4zc2a";
	const target = { repo, collection, rkey };
	const uri = `at://${repo}/${collection}/${rkey}`;
	const record = (text: string) => ({
		$type: collection,
		createdAt: "2025-04-01T00:00:00.000Z",
		text,
	});
	const pixel = Uint8Array.from(
		atob(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
		),
		(c) => c.charCodeAt(0),
	);

	async function request(
		method: string,
		init: RequestInit,
		status = 200,
		query?: Record<string, string>,
	) {
		const url = new URL("/xrpc/com.atproto." + method, origin);
		if (query) url.search = new URLSearchParams(query).toString();
		const headers = new Headers(init.headers);
		if (init.method === "POST" || method === "repo.listMissingBlobs")
			headers.set("authorization", "Bearer " + token);
		const res = await send(
			new Request(url, { ...init, headers, redirect: "manual" }),
		);
		expect(res.status, method).toBe(status);
		return res;
	}
	async function post<T = unknown>(method: string, body: object, status = 200) {
		const res = await request(
			"repo." + method,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			},
			status,
		);
		return res.json() as Promise<T>;
	}
	async function read<T>(
		method: string,
		query: Record<string, string>,
		status = 200,
	) {
		return (await request(method, {}, status, query)).json() as Promise<T>;
	}
	type Entry = { uri: string; cid: string; value: unknown };
	type BlobRef = {
		$type: string;
		ref: { $link: string };
		size: number;
		mimeType: string;
	};
	const head = async () =>
		(await read<{ cid: string }>("sync.getLatestCommit", { did: repo })).cid;
	const get = () => read<Entry>("repo.getRecord", target);
	const upload = await request("repo.uploadBlob", {
		method: "POST",
		headers: { "content-type": "image/png" },
		body: pixel,
	});
	const { blob } = (await upload.json()) as { blob: BlobRef };
	expect(blob).toMatchObject({
		$type: "blob",
		mimeType: "image/png",
		size: pixel.byteLength,
	});
	const initial = record("First edition");
	const created = await post<Pick<Entry, "cid" | "uri">>("createRecord", {
		...target,
		record: initial,
	});
	expect(created.uri).toBe(uri);
	expect(await get()).toMatchObject({ uri, cid: created.cid, value: initial });
	const first = await head();
	const revised = record("Second edition");
	const updated = await post<Pick<Entry, "cid" | "uri">>("putRecord", {
		...target,
		record: revised,
		swapRecord: created.cid,
		swapCommit: first,
	});
	expect(updated.uri).toBe(uri);
	const second = await head();
	expect(second).not.toBe(first);
	const illustrated = {
		...record("Illustrated edition"),
		embed: {
			$type: "app.bsky.embed.images",
			images: [{ image: blob, alt: "One pixel" }],
		},
	};
	const writes = [
		{
			$type: "com.atproto.repo.applyWrites#update",
			collection,
			rkey,
			value: illustrated,
		},
	];
	const conflicts: [string, object][] = [
		["putRecord", { ...target, record: initial, swapRecord: created.cid }],
		["deleteRecord", { ...target, swapRecord: created.cid }],
		["applyWrites", { repo, writes, swapCommit: first }],
	];
	for (const [method, body] of conflicts) {
		const response = await post(method, body, 400);
		expect(response).toMatchObject({ error: "InvalidSwap" });
		expect(await head()).toBe(second);
		expect(await get()).toMatchObject({
			uri,
			cid: updated.cid,
			value: revised,
		});
	}
	await post("applyWrites", { repo, writes, swapCommit: second });
	const current = await get();
	expect(current).toMatchObject({ uri, value: illustrated });
	const { records } = await read<{ records: Entry[] }>("repo.listRecords", {
		repo,
		collection,
		limit: "100",
	});
	expect(records.find((r) => r.uri === uri)?.cid).toBe(current.cid);
	const cid = blob.ref.$link;
	const missing = await read<{ blobs: { cid: string }[] }>(
		"repo.listMissingBlobs",
		{},
	);
	expect(missing.blobs.map((entry) => entry.cid)).not.toContain(cid);
	const image = await request("sync.getBlob", {}, 200, { did: repo, cid });
	expect(new Uint8Array(await image.arrayBuffer())).toEqual(pixel);
	await post("deleteRecord", {
		...target,
		swapRecord: current.cid,
		swapCommit: await head(),
	});
	expect(await read("repo.getRecord", target, 400)).toMatchObject({
		error: "RecordNotFound",
	});
	// Pinned from the reference PDS. A change on either side needs review.
	expect([created.cid, updated.cid, current.cid, cid]).toEqual([
		"bafyreifdgr2pajc4q3v4qmg4ji6oouecr44xejo2x4l6c5trobat25ivme",
		"bafyreidwod7dgjig5yjjmz25cvdhw2coxe7rrwkkkghgjhivv5x42bx2ea",
		"bafyreieo67wtaghja4ltellstacpjf6j6xbkyjxmkdy6g2avmt2rqkmrfm",
		"bafkreicddtwwsfvcuinbk3ryoanp4vn3274is2p3x7cw277athkh6jsuma",
	]);
}
