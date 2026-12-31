import { vi } from "vitest";
import type { MemberEnv } from "../src/index";
import { env } from "./helpers";
const bucket = env.BLOBS!;
const decode = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const png = decode(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
);
export const second = decode(
	"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAAC0lEQVR4nGNgAAEAAAYAAf6MZ8gAAAAASUVORK5CYII=",
);
export const large = decode(
	"iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAAAAACoBHk5AAAAC0lEQVR4nGNgwAcAAB4AAfb96ZYAAAAASUVORK5CYII=",
);
// A green square of 40 pixels from the canvas of WebKit 27.2, without its
// application segments. Nine blocks of 16 pixels, a restart after each three.
export const restarted = decode(
	"/9j/wAARCAAoACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwABAQEBAQECAQECAwICAgMEAwMDAwQFBAQEBAQFBgUFBQUFBQYGBgYGBgYGBwcHBwcHCAgICAgJCQkJCQkJCQkJ/9sAQwEBAgICAgIEAgIECgcFBwoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoK/90ABAAD/9oADAMBAAIRAxEAPwD4fooor8/P8hwooooAKKKKAP/Q+H6KKK/Pz/IcKKKKACiiigD/0fh+iiivz8/yHCiiigAooooA/9k=",
);
// A single gray pixel. One quantization table and the two one-symbol
// Huffman tables for a zero DC difference and end of block.
const counts = [1, ...Array(15).fill(0), 0];
export const jpg = new Uint8Array([
	255,
	216,
	255,
	219,
	0,
	67,
	0,
	...Array(64).fill(1),
	255,
	192,
	0,
	11,
	8,
	0,
	1,
	0,
	1,
	1,
	1,
	17,
	0,
	255,
	196,
	0,
	38,
	0,
	...counts,
	16,
	...counts,
	255,
	218,
	0,
	8,
	1,
	1,
	0,
	0,
	63,
	0,
	63,
	255,
	217,
]);
export function observe() {
	const put = vi.fn(bucket.put.bind(bucket));
	const get = vi.fn(bucket.get.bind(bucket));
	const remove = vi.fn(bucket.delete.bind(bucket));
	return {
		put,
		get,
		remove,
		storage: { put, get, delete: remove } as unknown as R2Bucket,
	};
}

// Count actual calls across the Worker boundary, including the two facets.
// Keep disposal and the underlying workerd methods bound to their own stub.
export function countedMember(member: MemberEnv, calls: string[]) {
	function track<T extends object>(stub: T): T {
		return new Proxy(stub, {
			get(target, key) {
				if (key === "then") return undefined;
				const value = Reflect.get(target, key, target);
				if (typeof value !== "function") return value;
				return (...args: unknown[]) => {
					if (typeof key === "string") calls.push(key);
					const result = Reflect.apply(value, target, args);
					return key === "authStore" || key === "media" || key === "repo"
						? Promise.resolve(result).then(track)
						: result;
				};
			},
		});
	}
	const ns = member.ACCOUNT;
	return {
		...member,
		ACCOUNT: {
			idFromName: ns.idFromName.bind(ns),
			get: (id: DurableObjectId) => track(ns.get(id)),
		} as MemberEnv["ACCOUNT"],
	};
}
