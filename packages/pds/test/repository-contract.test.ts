import { it, expect, vi } from "vitest";
import { checkRepository } from "../../../test/repository-contract";
import { env, worker } from "./helpers";

it("matches the reference record and media contract in workerd", async () => {
	// Keep relay notifications local even if the fixture's relay changes.
	const outbound = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async () => new Response(null, { status: 200 }));
	try {
		await checkRepository("http://pds.test", env.DID, env.AUTH_TOKEN, (req) =>
			worker.fetch(req, env),
		);
		for (const [url] of outbound.mock.calls) {
			expect(url).toBe(
				"https://relay.invalid/xrpc/com.atproto.sync.requestCrawl",
			);
		}
	} finally {
		outbound.mockRestore();
	}
});
