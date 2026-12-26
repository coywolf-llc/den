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
