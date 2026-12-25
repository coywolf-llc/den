import { describe, expect, it } from "vitest";

import { resolveRegistryRelease } from "../src/registry.js";
import { jsonResponse, requestUrl } from "./helpers.js";

describe("resolveRegistryRelease", () => {
	it("resolves a dist-tag to a version, repository, and exact Den dependencies", async () => {
		const requested: string[] = [];
		const fetcher: typeof fetch = async (input) => {
			requested.push(requestUrl(input).href);
			return jsonResponse({
				name: "@coywolf/den",
				version: "0.19.0",
				repository: {
					type: "git",
					url: "git+https://github.com/coywolf-llc/den.git",
					directory: "packages/pds",
				},
				dependencies: {
					"@coywolf/den-oauth-provider": "0.6.0",
					"@coywolf/den-spaces": "0.1.0",
					hono: "^4.11.3",
					"@coywolf/unrelated": "1.0.0",
					"@coywolf/den-other": "1.0.0",
				},
			});
		};

		const release = await resolveRegistryRelease(
			"@coywolf/den",
			"latest",
			fetcher,
		);

		expect(requested).toEqual([
			"https://registry.npmjs.org/@coywolf%2Fden/latest",
		]);
		expect(release).toEqual({
			name: "@coywolf/den",
			version: "0.19.0",
			repository: {
				owner: "coywolf-llc",
				repo: "den",
				directory: "packages/pds",
			},
			denDependencies: {
				"@coywolf/den-oauth-provider": "0.6.0",
				"@coywolf/den-spaces": "0.1.0",
			},
		});
	});

	it("ignores Den dependencies that are not exact versions", async () => {
		const release = await resolveRegistryRelease(
			"@coywolf/den",
			"0.2.0",
			async () =>
				jsonResponse({
					name: "@coywolf/den",
					version: "0.2.0",
					dependencies: { "@coywolf/den-oauth-provider": "workspace:*" },
				}),
		);

		expect(release.denDependencies).toEqual({});
		expect(release.repository).toBeUndefined();
	});

	it("reports a tag npm does not know", async () => {
		await expect(
			resolveRegistryRelease(
				"@coywolf/den",
				"nope",
				async () =>
					new Response("not found", { status: 404, statusText: "Not Found" }),
			),
		).rejects.toThrow(
			"npm could not resolve @coywolf/den@nope (404 Not Found).",
		);
	});

	it("rejects metadata for a different package", async () => {
		await expect(
			resolveRegistryRelease("@coywolf/den", "latest", async () =>
				jsonResponse({ name: "other", version: "1.0.0" }),
			),
		).rejects.toThrow("npm returned invalid metadata");
	});
});
