import { createExecutionContext, evictDurableObject } from "cloudflare:test";
import { decodeAll } from "@atproto/lex-cbor";
import { describe, expect, it } from "vitest";
import { fetchMember, memberObjectId, type MemberEnv } from "../src/index";
import { env, runInDurableObject } from "./helpers";
import { slots } from "./fixtures/pds-worker/members";

const [east, west] = slots(env) as [MemberEnv, MemberEnv];
// Other tests may retain remote references to the shared write fixtures.
const retiring = slots(env).find((row) => row.HANDLE === "retiring.test")!;
const account = (row: MemberEnv) =>
	row.ACCOUNT.get(memberObjectId(row, row.MEMBER.id));
const path = "/xrpc/com.atproto.sync.subscribeRepos";
const options = { headers: { Upgrade: "websocket" } };
const subscribe = (row: MemberEnv) =>
	fetchMember(
		new Request("https://" + row.PDS_HOSTNAME + path, options),
		row,
		createExecutionContext(),
	);

function reader(response: Response) {
	expect(response.status).toBe(101);
	const socket = response.webSocket!;
	const notices: unknown[] = [];
	socket.addEventListener("message", ({ data }) => {
		if (typeof data === "string") throw new Error("Expected binary frame");
		const [header, body] = [...decodeAll(new Uint8Array(data))];
		notices.push({ header, body });
	});
	socket.addEventListener("close", ({ code }) => {
		notices.push({ code });
		socket.close(1000);
	});
	socket.accept();
	return { socket, notices };
}

async function refused(row: MemberEnv) {
	const res = await subscribe(row);
	expect(res.status).toBe(400);
	expect(res.webSocket).toBeNull();
	expect(res.headers.get("cache-control")).toBe("no-store");
	expect(await res.json()).toMatchObject({ error: "RepoDeactivated" });
}

describe("member subscription lifecycle", () => {
	it("ends only this member's streams after its inactive event and refuses a stale directory upgrade", async () => {
		const first = reader(await subscribe(retiring));
		const second = reader(await subscribe(retiring));
		const peer = reader(await subscribe(west));
		try {
			const before = await account(west).getFirehoseStatus();
			await evictDurableObject(account(retiring));
			expect(
				(await account(retiring).getFirehoseStatus()).subscribers,
			).toHaveLength(2);
			// Keep the facet inside the object so no remote reference pins it on eviction.
			await runInDurableObject(account(retiring), async (instance) => {
				const repo = await instance.repo();
				await repo.deactivateAccount();
				await repo.deactivateAccount();
			});
			await refused(retiring);
			await expect
				.poll(
					async () =>
						(await account(retiring).getFirehoseStatus()).subscribers.length,
				)
				.toBe(0);
			for (const stream of [first, second]) {
				expect(stream.notices).toMatchObject([
					{
						header: { op: 1, t: "#account" },
						body: { did: retiring.DID, active: false, status: "deactivated" },
					},
					{ code: 1001 },
				]);
			}
			expect(await account(west).getFirehoseStatus()).toEqual(before);
			expect(peer.notices).toEqual([]);
			await evictDurableObject(account(retiring));
			await refused(retiring);
			await account(retiring).repo().activateAccount();
			const fresh = reader(await subscribe(retiring));
			fresh.socket.close(1000);
		} finally {
			for (const { socket } of [first, second, peer]) socket.close(1000);
		}
	});

	it("leaves no reader behind when an upgrade races deactivation", async () => {
		const [res] = await Promise.all([
			subscribe(west),
			account(west).repo().deactivateAccount(),
		]);
		if (res.status === 101) reader(res);
		else expect(res.status).toBe(400);
		try {
			await refused(west);
			await expect
				.poll(
					async () =>
						(await account(west).getFirehoseStatus()).subscribers.length,
				)
				.toBe(0);
		} finally {
			res.webSocket?.close(1000);
			await account(west).repo().activateAccount();
		}
	});

	it("cleans up a reader after interruption between the durable write and close", async () => {
		const first = reader(await subscribe(east));
		try {
			await runInDurableObject(account(east), async (instance) => {
				const storage = await instance.getStorage();
				await storage.setActive(false);
			});
			await refused(east);
			await account(east).repo().deactivateAccount();
			await expect.poll(() => first.notices).toEqual([{ code: 1001 }]);
		} finally {
			first.socket.close(1000);
			await account(east).repo().activateAccount();
		}
	});

	it("keeps standalone subscriptions available during migration", async () => {
		const standalone = env.ACCOUNT.get(
			env.ACCOUNT.idFromName("standalone-retirement"),
		);
		const url = "https://" + env.PDS_HOSTNAME + path;
		const first = reader(await standalone.fetch(url, options));
		try {
			await standalone.repo().deactivateAccount();
			const second = reader(await standalone.fetch(url, options));
			try {
				expect((await standalone.getFirehoseStatus()).subscribers).toHaveLength(
					2,
				);
			} finally {
				second.socket.close(1000);
			}
		} finally {
			first.socket.close(1000);
		}
	});
});
