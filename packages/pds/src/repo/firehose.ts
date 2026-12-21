import { encode as cborEncode } from "../cbor-compat";
import type { Sequencer, SeqEvent } from "./sequencer";

const maxBytes = 1024 * 1024;
type StreamSocket = WebSocket & { readonly bufferedAmount?: number };
interface ReplayPage {
	sent: number;
	bytes: number;
}
interface StreamState {
	cursor: number;
	sentBytes?: number;
}

/**
 * Encodes and delivers firehose frames to connected WebSocket clients.
 *
 * Runs inside the Durable Object that holds the relay's WebSocket, so
 * nothing here may await slow I/O: a storage op that can't complete in
 * time makes Cloudflare reset the DO, dropping the firehose and
 * desyncing the relay.
 */
export class Firehose {
	constructor(
		private sequencer: Sequencer,
		private getWebSockets: () => WebSocket[],
	) {}

	/**
	 * Encode a firehose frame (header + body CBOR).
	 */
	private encodeFrame(header: object, body: object): Uint8Array {
		const headerBytes = cborEncode(header as any);
		const bodyBytes = cborEncode(body as any);

		const frame = new Uint8Array(headerBytes.length + bodyBytes.length);
		frame.set(headerBytes, 0);
		frame.set(bodyBytes, headerBytes.length);

		return frame;
	}

	/**
	 * Encode any event frame based on its type.
	 */
	private encodeEventFrame(event: SeqEvent): Uint8Array {
		const header = { op: 1, t: `#${event.type}` };
		return this.encodeFrame(header, event.event);
	}

	/**
	 * Encode an error frame.
	 */
	private encodeErrorFrame(error: string, message: string): Uint8Array {
		const header = { op: -1 };
		const body = { error, message };
		return this.encodeFrame(header, body);
	}

	/**
	 * Encode an #info message (op:1, t:'#info'). Used for non-fatal
	 * conditions like OutdatedCursor where the stream continues.
	 */
	private encodeInfoFrame(name: string, message: string): Uint8Array {
		const header = { op: 1, t: "#info" };
		const body = { name, message };
		return this.encodeFrame(header, body);
	}

	// A close may race another broadcast while a hibernating socket is
	// still listed. Never send a later event after abandoning a cursor.
	private readonly stopped = new WeakSet<WebSocket>();

	private stop(
		ws: WebSocket,
		code: number,
		reason: string,
		notice?: Uint8Array,
		remaining = maxBytes,
	) {
		this.stopped.add(ws);
		try {
			if (notice && notice.byteLength <= remaining) ws.send(notice);
		} catch {
			// Closing is still necessary after a failed notification.
		}
		try {
			ws.close(code, reason);
		} catch {
			// Some runtimes restrict application close codes.
			try {
				ws.close();
			} catch {
				/* already closing */
			}
		}
	}

	private available(ws: StreamSocket, attachment: StreamState): number {
		// Without a queue counter, count all bytes since the upgrade.
		const buffered = ws.bufferedAmount ?? attachment.sentBytes ?? 0;
		return Number.isSafeInteger(buffered) && buffered >= 0
			? Math.max(0, maxBytes - buffered)
			: 0;
	}

	private deliver(
		ws: StreamSocket,
		frame: Uint8Array,
		seq: number,
		page?: ReplayPage,
	): boolean {
		if (
			this.stopped.has(ws) ||
			(ws.readyState !== undefined && ws.readyState !== 1)
		)
			return false;
		const state = ws.deserializeAttachment() as StreamState;
		const remaining = maxBytes - (page?.bytes ?? 0);
		const room = Math.min(remaining, this.available(ws, state));
		if (
			frame.byteLength > maxBytes ||
			(page?.sent === 0 && frame.byteLength > remaining)
		) {
			this.stop(
				ws,
				1009,
				"Snapshot required",
				this.encodeInfoFrame("OutdatedCursor", "Fetch a repository snapshot"),
				room,
			);
			return false;
		}
		if (page?.sent === 1000 || frame.byteLength > room) {
			this.stop(
				ws,
				1013,
				"Resume from last cursor",
				this.encodeErrorFrame(
					"ConsumerTooSlow",
					"Resume from the last received cursor",
				),
				room,
			);
			return false;
		}
		ws.send(frame);
		state.cursor = seq;
		if (ws.bufferedAmount == null)
			state.sentBytes = (state.sentBytes ?? 0) + frame.byteLength;
		ws.serializeAttachment(state);
		return true;
	}

	async backfill(ws: WebSocket, cursor: number): Promise<void> {
		try {
			await this.replay(ws, cursor);
		} catch (error) {
			this.stop(ws, 1013, "Resume from last cursor");
			throw error;
		}
	}

	private async replay(ws: StreamSocket, cursor: number): Promise<void> {
		const latestSeq = this.sequencer.getLatestSeq();
		if (cursor > latestSeq) {
			this.stop(
				ws,
				1008,
				"FutureCursor",
				this.encodeErrorFrame("FutureCursor", "Cursor is in the future"),
			);
			return;
		}
		const earliestSeq = this.sequencer.getEarliestSeq();
		let effectiveCursor = cursor;
		const page = { sent: 0, bytes: 0 };
		if (earliestSeq !== null && cursor < earliestSeq - 1) {
			const info = this.encodeInfoFrame(
				"OutdatedCursor",
				"Requested cursor exceeded retention window; some events skipped",
			);
			ws.send(info);
			page.bytes += info.byteLength;
			if (ws.bufferedAmount == null) {
				const state = ws.deserializeAttachment() as StreamState;
				state.sentBytes = page.bytes;
				ws.serializeAttachment(state);
			}
			effectiveCursor = earliestSeq - 1;
		}

		while (effectiveCursor < latestSeq) {
			const events = await this.sequencer.getEventsSince(effectiveCursor, 64);
			if (!events.length) return; // only empty legacy rows remain
			for (const event of events) {
				const frame = this.encodeEventFrame(event);
				if (!this.deliver(ws, frame, event.seq, page)) return;
				page.bytes += frame.byteLength;
				page.sent++;
				effectiveCursor = event.seq;
			}
		}
	}

	/** Stop live and hibernating readers after the final account event. */
	closeSubscribers(): void {
		for (const socket of this.getWebSockets()) {
			if (socket.readyState === WebSocket.OPEN) {
				this.stop(socket, 1001, "Account inactive");
			}
		}
	}

	/** A failed reader must not delay other sockets or skip forward. */
	async broadcast(event: SeqEvent): Promise<void> {
		const frame = this.encodeEventFrame(event);
		for (const ws of this.getWebSockets()) {
			try {
				this.deliver(ws, frame, event.seq);
			} catch {
				this.stop(ws, 1013, "Resume from last cursor");
			}
		}
	}
}
