import { it, expect, vi, afterEach } from "vitest";
import { PDSClient } from "../../src/cli/utils/pds-client";
import { countMissingBlobs } from "../../src/cli/utils/checks";
afterEach(() => {
	vi.unstubAllGlobals();
});
it("refuses to certify media using a legacy metadata-only response", async () => {
	vi.stubGlobal("fetch", async () => Response.json({ blobs: [] }));
	await expect(
		countMissingBlobs(new PDSClient("https://destination.test")),
	).rejects.toThrow(/Update the destination/);
});
it("reads beyond an empty verified page and counts shared images once", async () => {
	const first = { cid: "synthetic", recordUri: "at://example.test/post/one" };
	const pages = [
		{ blobs: [], cursor: "next" },
		{ blobs: [first, { ...first, recordUri: "at://example.test/post/two" }] },
	];
	vi.stubGlobal("fetch", async (url: URL) => {
		expect(url.searchParams.get("cursor")).toBe(
			pages.length === 2 ? null : "next",
		);
		return Response.json({ ...pages.shift(), verification: "public-cid-v1" });
	});
	expect(
		await countMissingBlobs(new PDSClient("https://destination.test")),
	).toBe(1);
	expect(pages).toHaveLength(0);
});
it("asks whether the destination verifies media without reading any", async () => {
	const seen: URL[] = [];
	let verification: string | undefined;
	vi.stubGlobal("fetch", async (url: URL) => {
		seen.push(url);
		return Response.json({ blobs: [], verification });
	});
	const client = new PDSClient("https://destination.test");
	await expect(client.requireMediaVerification()).rejects.toThrow(
		/Update the destination/,
	);
	verification = "public-cid-v1";
	await expect(client.requireMediaVerification()).resolves.toBeUndefined();
	expect(seen).toHaveLength(2);
	for (const url of seen) {
		expect(url.pathname).toBe("/xrpc/com.atproto.repo.listMissingBlobs");
		// Content IDs are base32 or base58, so none sorts after a tilde.
		expect(url.searchParams.get("cursor")).toBe("~");
		expect(url.searchParams.get("limit")).toBe("1");
	}
});
