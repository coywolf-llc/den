import { createExecutionContext, evictDurableObject } from "cloudflare:test";
import { describe, it, expect, vi } from "vitest";
import {
	fetchMember,
	memberObjectId,
	retryRelay,
	type MemberEnv,
} from "../src/index";
import { assertStandalone, initializeMember } from "../src/account-routing";
import { env, worker, runInDurableObject } from "./helpers";
import { slots } from "./fixtures/pds-worker/members";

const [east, west, spare, moving] = slots(env) as [
	MemberEnv,
	MemberEnv,
	MemberEnv,
	MemberEnv,
];
function account(row: MemberEnv) {
	return row.ACCOUNT.get(memberObjectId(row, row.MEMBER.id));
}
function call(
	row: MemberEnv,
	path = "/.well-known/did.json",
	init?: RequestInit,
) {
	return fetchMember(
		new Request("https://" + row.PDS_HOSTNAME + path, init),
		row,
		createExecutionContext(),
	);
}

describe("member dispatch", () => {
	it("selects the owning repository and issuer in both orders without a default identity", async () => {
		for (const row of [east, west, east, west, east, west]) {
			const [doc, oauth] = await Promise.all([
				call(row),
				call(row, "/.well-known/oauth-authorization-server"),
			]);
			expect(doc.status).toBe(200);
			expect(((await doc.json()) as { id: string }).id).toBe(row.DID);
			expect(oauth.status).toBe(200);
			expect(((await oauth.json()) as { issuer: string }).issuer).toBe(
				"https://" + row.PDS_HOSTNAME,
			);
		}
		expect(account(east).id.equals(account(west).id)).toBe(false);
	});

	it("lists each member's actual repository state across deactivation and reactivation", async () => {
		const list = async (row: MemberEnv) => {
			const response = await call(row, "/xrpc/com.atproto.sync.listRepos");
			expect(response.status).toBe(200);
			return response.json();
		};
		const snapshot = async (row: MemberEnv) => {
			const response = await call(
				row,
				"/xrpc/com.atproto.sync.getLatestCommit?did=" + row.DID,
			);
			expect(response.status).toBe(200);
			const { cid, rev } = await response.json<{ cid: string; rev: string }>();
			return { did: row.DID, head: cid, rev, active: true };
		};

		const [a, b] = await Promise.all([snapshot(east), snapshot(west)]);
		expect(await list(east)).toEqual({ repos: [a] });
		using repo = await account(east).repo();
		await repo.deactivateAccount();
		try {
			const [inactive, other] = await Promise.all([list(east), list(west)]);
			expect(inactive).toEqual({
				repos: [{ ...a, active: false, status: "deactivated" }],
			});
			expect(other).toEqual({ repos: [b] });
			const status = await call(
				east,
				"/xrpc/com.atproto.sync.getRepoStatus?did=" + east.DID,
			);
			expect(await status.json()).toEqual({
				did: east.DID,
				active: false,
				status: "deactivated",
			});
			const latest = await call(
				east,
				"/xrpc/com.atproto.sync.getLatestCommit?did=" + east.DID,
			);
			expect(latest.status).toBe(400);
			expect(await latest.json()).toMatchObject({ error: "RepoDeactivated" });
		} finally {
			await repo.activateAccount();
		}
		expect(await list(east)).toEqual({ repos: [a] });
	});

	it("requires an active exact HTTPS origin and an explicit selection", async () => {
		const path = "/.well-known/atproto-did";
		for (const url of [
			"https://west.test",
			"https://east.test.evil.test",
			"http://east.test",
			"https://east.test:444",
		]) {
			expect(
				(
					await fetchMember(
						new Request(url + path),
						east,
						createExecutionContext(),
					)
				).status,
			).toBe(404);
		}
		expect(
			(await call({ ...east, MEMBER: { ...east.MEMBER, active: false } }, path))
				.status,
		).toBe(404);
		expect(
			(await call({ ...east, MEMBER: undefined } as unknown as MemberEnv, path))
				.status,
		).toBe(404);
		expect(
			(await worker.fetch(new Request("https://east.test" + path), east))
				.status,
		).toBe(503);
	});

	it("rejects inconsistent metadata and credentials before serving even a public DID", async () => {
		for (const change of [
			{ MEMBER: { ...east.MEMBER, id: west.MEMBER.id } },
			{ MEMBER: { ...east.MEMBER, handleRevision: 2 } },
			{ MEMBER: { ...east.MEMBER, keyGeneration: 2 } },
			{ MEMBER: { ...east.MEMBER, id: "" } },
			{ DID: west.DID },
			{ HANDLE: west.HANDLE },
			{ SIGNING_KEY: west.SIGNING_KEY },
			{ SIGNING_KEY_PUBLIC: west.SIGNING_KEY_PUBLIC },
			{ JWT_SECRET: west.JWT_SECRET },
			{ AUTH_TOKEN: west.AUTH_TOKEN },
			{ PASSWORD_HASH: west.PASSWORD_HASH },
			{ SPACES: env.SPACES },
			{ BLOBS: env.BLOBS },
		]) {
			expect(
				(await call({ ...east, ...change }, "/.well-known/atproto-did")).status,
			).toBe(503);
		}
		expect(await (await call(west, "/.well-known/atproto-did")).text()).toBe(
			west.DID,
		);
	});

	it("checks the owner on a scheduled relay recovery", async () => {
		await expect(
			retryRelay({ ...east, DID: west.DID }, "https://relay.invalid"),
		).rejects.toThrow("Member unavailable");
	});

	it("checks the stored owner on restart and refuses a changed identity", async () => {
		const stub = account(spare);
		await stub.healthCheck();
		await runInDurableObject(stub, async (_, ctx) => {
			expect(() => assertStandalone(ctx)).toThrow("Missing member");
			await expect(initializeMember(ctx, west)).rejects.toThrow(
				"Wrong account object",
			);
			for (const change of [
				{ DID: west.DID },
				{ PDS_HOSTNAME: west.PDS_HOSTNAME },
				{ HANDLE: west.HANDLE },
				{ MEMBER: { ...spare.MEMBER, keyGeneration: 2 } },
				{
					SIGNING_KEY: west.SIGNING_KEY,
					SIGNING_KEY_PUBLIC: west.SIGNING_KEY_PUBLIC,
				},
			]) {
				await expect(
					initializeMember(ctx, { ...spare, ...change }),
				).rejects.toThrow("owner conflict");
			}
		});
		await evictDurableObject(stub);
		expect((await call(spare)).status).toBe(200);
	});

	it("accepts a new handle with a higher revision and refuses rollback", async () => {
		await runInDurableObject(account(moving), async (_, ctx) => {
			const next = {
				...moving,
				HANDLE: "new.test",
				MEMBER: { ...moving.MEMBER, handleRevision: 2 },
			};
			await initializeMember(ctx, next);
			await expect(initializeMember(ctx, moving)).rejects.toThrow(
				"owner conflict",
			);
			await expect(
				initializeMember(ctx, { ...next, HANDLE: "other.test" }),
			).rejects.toThrow("owner conflict");
		});
	});

	it("refuses to adopt pre-existing data without an owner", async () => {
		const legacy = { ...east, ACCOUNT: env.ACCOUNT };
		await runInDurableObject(account(legacy), async (_, ctx) => {
			ctx.storage.sql.exec("CREATE TABLE existing (id INTEGER)");
			await expect(initializeMember(ctx, legacy)).rejects.toThrow(
				"Unowned data",
			);
		});
	});

	it("leaves handle changes to the directory", async () => {
		const result = await call(east, "/xrpc/com.atproto.identity.updateHandle", {
			method: "POST",
			headers: {
				Authorization: "Bearer " + east.AUTH_TOKEN,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ handle: "other.test" }),
		});
		expect(result.status).toBe(403);
	});

	it("uses the correct object for simultaneous writes and reads", async () => {
		const both = [east, west];
		const write = async (row: MemberEnv, token: string) =>
			call(row, "/xrpc/com.atproto.repo.putRecord", {
				method: "POST",
				headers: {
					Authorization: "Bearer " + token,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					repo: row.DID,
					collection: "app.bsky.actor.profile",
					rkey: "self",
					record: { $type: "app.bsky.actor.profile", displayName: row.HANDLE },
				}),
			});
		expect((await write(east, west.AUTH_TOKEN)).status).toBe(401);
		const results = await Promise.all(
			both.map((row) => write(row, row.AUTH_TOKEN)),
		);
		expect(results.map((r) => r.status)).toEqual([200, 200]);
		for (const row of both) {
			const res = await call(
				row,
				"/xrpc/com.atproto.repo.getRecord?repo=" +
					row.DID +
					"&collection=app.bsky.actor.profile&rkey=self",
			);
			expect(res.status).toBe(200);
			const data = (await res.json()) as {
				uri: string;
				value: { displayName: string };
			};
			expect(data.uri).toBe("at://" + row.DID + "/app.bsky.actor.profile/self");
			expect(data.value.displayName).toBe(row.HANDLE);
		}
	});

	it("derives the same member name inside the EU jurisdiction and applies other hints only on get", async () => {
		const id = account(east).id;
		const get = vi.fn(() => account(east));
		const local = { idFromName: vi.fn(() => id), get };
		const base = {
			...local,
			idFromName: vi.fn(() => id),
			jurisdiction: vi.fn(() => local),
		};
		const ACCOUNT = base as unknown as MemberEnv["ACCOUNT"];
		const eu = { ...east, ACCOUNT, DATA_LOCATION: "eu" as const };
		expect(memberObjectId(eu, east.MEMBER.id)).toBe(id);
		expect((await call(eu)).status).toBe(200);
		expect(base.jurisdiction).toHaveBeenCalledWith("eu");
		expect(local.idFromName).toHaveBeenCalledWith("member:" + east.MEMBER.id);
		expect(base.idFromName).not.toHaveBeenCalled();
		expect(get).toHaveBeenCalledWith(id);
		expect(
			(await call({ ...east, ACCOUNT, DATA_LOCATION: "weur" })).status,
		).toBe(200);
		expect(get).toHaveBeenCalledWith(id, { locationHint: "weur" });
	});
});
