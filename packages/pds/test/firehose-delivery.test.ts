import { describe, expect, it } from "vitest";
import { Firehose } from "../src/repo/firehose";
import type { SeqSyncEvent, Sequencer } from "../src/repo/sequencer";

const limit = 1024 * 1024;
function sync(seq: number, size = 40): SeqSyncEvent {
	const time = "2026-12-21T00:00:00.000Z";
	return {
		type: "sync",
		seq,
		time,
		event: {
			did: "did:web:reader.example.org",
			rev: "3mp123456789a",
			seq,
			time,
			blocks: new Uint8Array(size),
		},
	};
}

function socket(
	options: {
		opaque?: boolean;
		throwAt?: number;
		failClose?: boolean;
		drain?: boolean;
	} = {},
) {
	let attachment: { cursor: number; sentBytes?: number } = { cursor: 0 };
	let sent = 0,
		bytes = 0;
	const codes: number[] = [];
	const sizes: number[] = [];
	const ws = {
		get bufferedAmount() {
			return options.opaque ? undefined : bytes;
		},
		send(frame: Uint8Array) {
			if (++sent === options.throwAt) throw new Error("interrupted");
			bytes += frame.byteLength;
			sizes.push(frame.byteLength);
			if (options.drain) bytes = 0;
		},
		close(code: number) {
			if (options.failClose) throw Error("closed");
			codes.push(code);
		},
		deserializeAttachment: () => ({ ...attachment }),
		serializeAttachment: (state: typeof attachment) => {
			attachment = { ...state };
		},
	} as unknown as WebSocket;
	return { ws, codes, sizes, cursor: () => attachment.cursor };
}

function sender(
	sockets: ReturnType<typeof socket>[],
	rows: SeqSyncEvent[] = [],
) {
	const seq = {
		getEarliestSeq: () => rows[0]?.seq ?? null,
		getLatestSeq: () => rows.at(-1)?.seq ?? 0,
		getEventsSince: (cursor: number, count: number) =>
			rows.filter((row) => row.seq > cursor).slice(0, count),
	} as unknown as Sequencer;
	return new Firehose(seq, () => sockets.map((s) => s.ws));
}

describe("firehose delivery limits", () => {
	it("keeps a missed send from becoming a later cursor, even when close fails", async () => {
		const broken = socket({ throwAt: 2 }),
			closing = socket({ throwAt: 2, failClose: true }),
			ok = socket();
		const bus = sender([broken, closing, ok]);
		for (let n = 1; n <= 3; n++) await bus.broadcast(sync(n));
		for (const peer of [broken, closing]) {
			expect(peer.cursor()).toBe(1);
			expect(peer.sizes).toHaveLength(1);
		}
		expect(broken.codes).toEqual([1013]);
		expect(ok.cursor()).toBe(3);
		expect(ok.codes).toEqual([]);
	});

	it("charges pending bytes independently for each reader", async () => {
		const slow = socket(),
			fast = socket({ drain: true });
		const bus = sender([slow, fast]);
		for (let n = 1; n <= 10; n++) await bus.broadcast(sync(n, 240000));
		expect(slow.codes).toEqual([1013]);
		expect(slow.cursor()).toBe(4);
		expect(slow.sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(limit);
		expect(fast.cursor()).toBe(10);
		expect(fast.codes).toEqual([]);
	});

	it("carries the conservative byte count across replay and a fresh sender without a queue gauge", async () => {
		const peer = socket({ opaque: true, drain: true });
		await sender([peer], [sync(1, 600000)]).backfill(peer.ws, 0);
		await sender([peer]).broadcast(sync(2, 600000));
		expect(peer.cursor()).toBe(1);
		expect(peer.codes).toEqual([1013]);
	});

	it("never adds an error frame past an exactly full page, even if the socket drained", async () => {
		const probe = socket();
		await sender([probe]).broadcast(sync(1, limit));
		expect(probe.codes).toEqual([1009]);
		expect(probe.cursor()).toBe(0);
		const sized = socket();
		await sender([sized]).broadcast(sync(1, 600000));
		const overhead = sized.sizes[0]! - 600000;
		const peer = socket({ drain: true });
		await sender([peer], [sync(1, limit - overhead), sync(2)]).backfill(
			peer.ws,
			0,
		);
		expect(peer.sizes).toEqual([limit]);
		expect(peer.codes).toEqual([1013]);
		expect(peer.cursor()).toBe(1);
	});

	it("counts the retention warning and requests a snapshot if the first retained event cannot fit", async () => {
		const peer = socket();
		const probe = socket();
		await sender([probe]).broadcast(sync(2, 600000));
		const overhead = probe.sizes[0]! - 600000;
		await sender([peer], [sync(2, limit - overhead)]).backfill(peer.ws, 0);
		expect(peer.cursor()).toBe(0);
		expect(peer.codes).toEqual([1009]);
		expect(peer.sizes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(limit);
	});

	it("uses snapshot recovery for a single oversized event in either path", async () => {
		const live = socket(),
			replay = socket();
		const event = sync(1, limit);
		const bus = sender([live], [event]);
		await bus.broadcast(event);
		await bus.backfill(replay.ws, 0);
		for (const peer of [live, replay]) {
			expect(peer.codes).toEqual([1009]);
			expect(peer.cursor()).toBe(0);
			expect(peer.sizes[0]).toBeLessThan(256);
		}
	});

	it("does not put a failed replay back into live service", async () => {
		const peer = socket({ throwAt: 2 });
		const bus = sender([peer], [sync(1), sync(2)]);
		await expect(bus.backfill(peer.ws, 0)).rejects.toThrow("interrupted");
		await bus.broadcast(sync(3));
		expect(peer.cursor()).toBe(1);
		expect(peer.sizes).toHaveLength(1);
		expect(peer.codes).toEqual([1013]);
	});
});
