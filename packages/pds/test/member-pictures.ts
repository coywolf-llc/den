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
