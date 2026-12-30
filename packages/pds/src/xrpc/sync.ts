import type { Context } from "hono";
import { isDid, isNsid, isRecordKey } from "@atcute/lexicons/syntax";
import type { AccountDurableObject } from "../account-do.js";
import type { AppEnv } from "../types.js";
import { publicPicture, publicPictures } from "../member-media";
import { hasMemberMedia } from "../account-routing";
import { detectContentType } from "../format.js";

export async function getRepo(
	c: Context<AppEnv>,
	accountDO: DurableObjectStub<AccountDurableObject>,
): Promise<Response> {
	const did = c.req.query("did");

	if (!did) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Missing required parameter: did",
			},
			400,
		);
	}

	// Validate DID format
	if (!isDid(did)) {
		return c.json(
			{ error: "InvalidRequest", message: "Invalid DID format" },
			400,
		);
	}

	if (did !== c.env.DID) {
		return c.json(
			{
				error: "RepoNotFound",
				message: `Repository not found for DID: ${did}`,
			},
			404,
		);
	}

	// Stream through the DO's fetch handler to avoid buffering the entire CAR
	return accountDO.fetch(
		new Request("https://do/xrpc/com.atproto.sync.getRepo"),
	);
}

// Keep one repository reference until both status reads complete.
async function syncStatus(accountDO: DurableObjectStub<AccountDurableObject>) {
	using repo = await accountDO.repo();
	return await Promise.all([repo.getStatus(), repo.getActive()]);
}

export async function getRepoStatus(
	c: Context<AppEnv>,
	accountDO: DurableObjectStub<AccountDurableObject>,
): Promise<Response> {
	const did = c.req.query("did");

	if (!did) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Missing required parameter: did",
			},
			400,
		);
	}

	// Validate DID format
	if (!isDid(did)) {
		return c.json(
			{ error: "InvalidRequest", message: "Invalid DID format" },
			400,
		);
	}

	if (did !== c.env.DID) {
		return c.json(
			{
				error: "RepoNotFound",
				message: `Repository not found for DID: ${did}`,
			},
			404,
		);
	}

	const [data, active] = await syncStatus(accountDO);

	if (active) {
		return c.json({
			did: data.did,
			active: true,
			rev: data.rev,
		});
	}

	return c.json({
		did: data.did,
		active: false,
		status: "deactivated",
	});
}

export async function listRepos(
	c: Context<AppEnv>,
	accountDO: DurableObjectStub<AccountDurableObject>,
): Promise<Response> {
	const [data, active] = await syncStatus(accountDO);

	return c.json({
		repos: [
			{
				did: data.did,
				head: data.head,
				rev: data.rev,
				active,
				...(!active && { status: "deactivated" }),
			},
		],
	});
}

export async function getLatestCommit(
	c: Context<AppEnv>,
	accountDO: DurableObjectStub<AccountDurableObject>,
): Promise<Response> {
	const did = c.req.query("did");

	if (!did) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Missing required parameter: did",
			},
			400,
		);
	}

	// Validate DID format
	if (!isDid(did)) {
		return c.json(
			{ error: "InvalidRequest", message: "Invalid DID format" },
			400,
		);
	}

	if (did !== c.env.DID) {
		return c.json(
			{
				error: "RepoNotFound",
				message: `Repository not found for DID: ${did}`,
			},
			404,
		);
	}

	const [data, active] = await syncStatus(accountDO);

	if (!active) {
		return c.json(
			{ error: "RepoDeactivated", message: "Repository has been deactivated" },
			400,
		);
	}

	return c.json({ cid: data.head, rev: data.rev });
}

export async function listBlobs(
	c: Context<AppEnv>,
	_accountDO: DurableObjectStub<AccountDurableObject>,
): Promise<Response> {
	if (hasMemberMedia(c.env)) {
		c.header("Cache-Control", "no-store");
		if (c.req.query("did") !== c.env.DID || c.req.queries("did")?.length !== 1)
			return c.body(null, 404);
		const limit = Number(c.req.query("limit") ?? 500);
		if (!Number.isSafeInteger(limit) || limit < 1)
			return c.json({ error: "InvalidRequest" }, 400);
		try {
			const page = await publicPictures(
				c.env,
				Math.min(1000, limit),
				c.req.query("cursor"),
			);
			if (!page) return c.body(null, 404);
			if ("error" in page) return c.json(page, 400);
			return c.json(page);
		} catch {
			return c.json({ error: "MediaUnavailable" }, 503);
		}
	}
	const did = c.req.query("did");

	if (!did) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Missing required parameter: did",
			},
			400,
		);
	}

	// Validate DID format
	if (!isDid(did)) {
		return c.json(
			{ error: "InvalidRequest", message: "Invalid DID format" },
			400,
		);
	}

	if (did !== c.env.DID) {
		return c.json(
			{
				error: "RepoNotFound",
				message: `Repository not found for DID: ${did}`,
			},
			404,
		);
	}

	// Check if blob storage is configured
	if (!c.env.BLOBS) {
		// No blobs configured, return empty list
		return c.json({ cids: [] });
	}

	// List blobs from R2 with prefix. The delimiter keeps nested key
	// namespaces (`${did}/staged/`, `${did}/space/…`) out of the public
	// listing — only promoted blobs at `${did}/${cid}` are enumerable.
	const prefix = `${did}/`;
	const cursor = c.req.query("cursor");
	const limit = Math.min(Number(c.req.query("limit")) || 500, 1000);

	const listed = await c.env.BLOBS.list({
		prefix,
		delimiter: "/",
		limit,
		cursor: cursor || undefined,
	});

	// Extract CIDs from keys (keys are "${did}/${cid}")
	const cids = listed.objects.map((obj) => obj.key.slice(prefix.length));

	const result: { cids: string[]; cursor?: string } = { cids };
	if (listed.truncated && listed.cursor) {
		result.cursor = listed.cursor;
	}

	return c.json(result);
}

export async function getBlocks(
	c: Context<AppEnv>,
	accountDO: DurableObjectStub<AccountDurableObject>,
): Promise<Response> {
	const did = c.req.query("did");
	const cidsParam = c.req.queries("cids");

	if (!did) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Missing required parameter: did",
			},
			400,
		);
	}

	if (!cidsParam || cidsParam.length === 0) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Missing required parameter: cids",
			},
			400,
		);
	}

	// Validate DID format
	if (!isDid(did)) {
		return c.json(
			{ error: "InvalidRequest", message: "Invalid DID format" },
			400,
		);
	}

	if (did !== c.env.DID) {
		return c.json(
			{
				error: "RepoNotFound",
				message: `Repository not found for DID: ${did}`,
			},
			404,
		);
	}

	const carBytes = await accountDO.repo().getBlocks(cidsParam);

	return new Response(carBytes, {
		status: 200,
		headers: {
			"Content-Type": "application/vnd.ipld.car",
			"Content-Length": carBytes.length.toString(),
		},
	});
}

export async function getBlob(
	c: Context<AppEnv>,
	_accountDO: DurableObjectStub<AccountDurableObject>,
): Promise<Response> {
	if (hasMemberMedia(c.env)) {
		c.header("Cache-Control", "no-store");
		const { origin } = c.env.MEDIA;
		const cid = c.req.query("cid");
		if (
			!origin ||
			!cid ||
			c.req.query("did") !== c.env.DID ||
			c.req.queries("did")?.length !== 1 ||
			c.req.queries("cid")?.length !== 1 ||
			c.req.header("Range") !== undefined
		)
			return c.body(null, 404);
		try {
			if (!(await publicPicture(c.env, cid))) return c.body(null, 404);
			const url = new URL("/xrpc/com.atproto.sync.getBlob", origin);
			url.searchParams.set("did", c.env.DID);
			url.searchParams.set("cid", cid);
			return c.body(null, 307, { Location: url.href });
		} catch {
			return c.body(null, 503);
		}
	}
	const did = c.req.query("did");
	const cid = c.req.query("cid");

	if (!did || !cid) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Missing required parameters: did, cid",
			},
			400,
		);
	}

	// Validate DID format
	if (!isDid(did)) {
		return c.json(
			{ error: "InvalidRequest", message: "Invalid DID format" },
			400,
		);
	}

	if (did !== c.env.DID) {
		return c.json(
			{
				error: "RepoNotFound",
				message: `Repository not found for DID: ${did}`,
			},
			404,
		);
	}

	// Check if blob storage is configured
	if (!c.env.BLOBS) {
		return c.json(
			{
				error: "ServiceUnavailable",
				message: "Blob storage is not configured",
			},
			503,
		);
	}

	// Access R2 directly (R2ObjectBody can't be serialized across RPC)
	const key = `${did}/${cid}`;
	const blob = await c.env.BLOBS.get(key);

	if (!blob) {
		return c.json(
			{
				error: "BlobNotFound",
				message: `Blob not found: ${cid}`,
			},
			404,
		);
	}

	// Determine content type, with fallback for missing or invalid values
	let contentType = blob.httpMetadata?.contentType;

	// If no content type or invalid wildcard, try to detect from content
	if (!contentType || contentType === "*/*") {
		// Read first few bytes to detect content type
		const [headerStream, bodyStream] = blob.body.tee();
		const reader = headerStream.getReader();
		const { value: headerBytes } = await reader.read();
		reader.releaseLock();

		if (headerBytes && headerBytes.length >= 12) {
			contentType =
				detectContentType(headerBytes) || "application/octet-stream";
		} else {
			contentType = "application/octet-stream";
		}

		return new Response(bodyStream, {
			status: 200,
			headers: {
				"Content-Type": contentType,
				"Content-Length": blob.size.toString(),
			},
		});
	}

	return new Response(blob.body, {
		status: 200,
		headers: {
			"Content-Type": contentType,
			"Content-Length": blob.size.toString(),
		},
	});
}

export async function getRecord(
	c: Context<AppEnv>,
	accountDO: DurableObjectStub<AccountDurableObject>,
): Promise<Response> {
	const did = c.req.query("did");
	const collection = c.req.query("collection");
	const rkey = c.req.query("rkey");

	if (!did) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Missing required parameter: did",
			},
			400,
		);
	}

	if (!collection) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Missing required parameter: collection",
			},
			400,
		);
	}

	if (!rkey) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Missing required parameter: rkey",
			},
			400,
		);
	}

	// Validate DID format
	if (!isDid(did)) {
		return c.json(
			{ error: "InvalidRequest", message: "Invalid DID format" },
			400,
		);
	}

	// Validate collection is an NSID
	if (!isNsid(collection)) {
		return c.json(
			{
				error: "InvalidRequest",
				message: "Invalid collection format (must be NSID)",
			},
			400,
		);
	}

	// Validate rkey format
	if (!isRecordKey(rkey)) {
		return c.json(
			{ error: "InvalidRequest", message: "Invalid rkey format" },
			400,
		);
	}

	// Check if this is our DID
	if (did !== c.env.DID) {
		return c.json(
			{
				error: "RepoNotFound",
				message: `Repository not found for DID: ${did}`,
			},
			404,
		);
	}

	try {
		const carBytes = await accountDO.repo().getRecordProof(collection, rkey);

		return new Response(carBytes, {
			status: 200,
			headers: {
				"Content-Type": "application/vnd.ipld.car",
				"Content-Length": carBytes.length.toString(),
			},
		});
	} catch (err) {
		// The proof CAR will still be returned even if the record doesn't exist
		// (to prove non-existence), so errors here indicate storage issues
		console.error("Error getting record proof:", err);
		return c.json(
			{
				error: "InternalServerError",
				message: "Failed to get record proof",
			},
			500,
		);
	}
}
