import { describe, expect, it, vi } from "vitest";
import type { LexiconPermissionSet } from "@getcirrus/oauth-provider";
import { createCachedPermissionSetResolver } from "../src/oauth";
import { env } from "./helpers";

const nsid = "org.example.basic";
const current: LexiconPermissionSet = {
	type: "permission-set",
	title: "Basic",
	permissions: [
		{ type: "permission", resource: "repo", collection: ["org.example.post"] },
	],
};

function account() {
	const id = env.ACCOUNT.newUniqueId();
	return () => env.ACCOUNT.get(id);
}

describe("permission refresh across account objects", () => {
	it("shares a verified lookup but refreshes every requesting stale cache", async () => {
		const accounts = [account(), account(), account()];
		for (const [i, slot] of accounts.entries()) {
			await slot()
				.authStore()
				.savePermissionSet(
					nsid,
					{ ...current, title: "old-" + i },
					Date.now() - 25 * 3600000,
				);
		}
		let complete!: (value: LexiconPermissionSet) => void;
		const network = {
			resolve: vi.fn(
				() =>
					new Promise<LexiconPermissionSet>((done) => {
						complete = done;
					}),
			),
		};
		// The first two slots overlap. Leave the third untouched. Each
		// request uses a new stub, even when it belongs to the same slot.
		for (const i of [0, 1, 0]) {
			const resolver = createCachedPermissionSetResolver(
				accounts[i]!(),
				network,
			);
			expect((await resolver.resolve(nsid))?.title).toBe("old-" + i);
		}
		expect(network.resolve).toHaveBeenCalledTimes(1);
		complete(current);
		await vi.waitFor(async () => {
			for (const slot of accounts.slice(0, 2)) {
				const cached = await slot().authStore().getPermissionSet(nsid);
				expect(cached).toMatchObject({ stale: false, set: current });
			}
		});
		const other = await accounts[2]!().authStore().getPermissionSet(nsid);
		expect(other).toMatchObject({ stale: true, set: { title: "old-2" } });
	});

	it("keeps distinct permission names independent in the same account", async () => {
		const slot = account();
		const second = "org.example.other";
		const lookup = vi.fn(async (name: string) => ({ ...current, title: name }));
		const read = (name: typeof nsid | typeof second) =>
			createCachedPermissionSetResolver(slot(), { resolve: lookup }).resolve(
				name,
			);
		const pair = await Promise.all([read(nsid), read(second)]);
		expect(pair.map((set) => set?.title)).toEqual([nsid, second]);
		expect((await read(second))?.title).toBe(second);
		expect((await read(nsid))?.title).toBe(nsid);
		expect(lookup).toHaveBeenCalledTimes(2);
	});

	it("releases failed lookups and retries without caching the failure", async () => {
		const slot = account();
		const resolve = vi
			.fn()
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValueOnce(null)
			.mockResolvedValue(current);
		const read = () =>
			createCachedPermissionSetResolver(slot(), { resolve }).resolve(nsid);
		await expect(read()).rejects.toThrow("offline");
		expect(await read()).toBeNull();
		expect(await slot().authStore().getPermissionSet(nsid)).toBeNull();
		expect(await read()).toEqual(current);
		expect(await read()).toEqual(current);
		expect(resolve).toHaveBeenCalledTimes(3);
	});
});
