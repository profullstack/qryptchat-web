import { describe, it, expect, vi, afterEach } from 'vitest';
import { readSse, SSE_STALL_MS } from '../../src/cli/api.js';
import { OPEN_CHAT_POLL_MS, openChatChanged } from '../../src/cli/tui.js';
import { SSEManager, SSE_KEEPALIVE_MS } from '../../src/lib/api/sse-manager.js';

const enc = new TextEncoder();

/** A body that yields the given chunks, then hangs until aborted (a dead but open connection). */
function hangingBody(chunks, signal) {
	return {
		async *[Symbol.asyncIterator]() {
			for (const c of chunks) yield enc.encode(c);
			await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
		},
	};
}

afterEach(() => vi.useRealTimers());

describe('qc realtime: stalled event streams', () => {
	it('gives up on a stream that sends nothing, pings included, for SSE_STALL_MS', async () => {
		vi.useFakeTimers();
		const conn = new AbortController();
		const onStall = vi.fn(() => conn.abort());
		const events = [];
		const done = readSse(hangingBody(['event: CONNECTED\ndata: {"data":{}}\n\n'], conn.signal), (e) => events.push(e), { stallMs: SSE_STALL_MS, onStall }).catch(() => 'ended');
		await vi.advanceTimersByTimeAsync(SSE_STALL_MS - 1);
		expect(onStall).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(2);
		expect(onStall).toHaveBeenCalledTimes(1);
		expect(await done).toBe('ended');
		expect(events.map((e) => e.type)).toEqual(['CONNECTED']);
	});

	it('keeps a stream that only receives keep-alive comments', async () => {
		vi.useFakeTimers();
		const conn = new AbortController();
		const onStall = vi.fn();
		let push;
		const body = {
			async *[Symbol.asyncIterator]() {
				while (!conn.signal.aborted) yield await new Promise((r) => (push = r));
			},
		};
		readSse(body, () => {}, { stallMs: SSE_STALL_MS, onStall }).catch(() => {});
		for (let i = 0; i < 10; i++) {
			await vi.advanceTimersByTimeAsync(SSE_KEEPALIVE_MS);
			push(enc.encode(`: keep-alive ${i}\n\n`));
		}
		expect(onStall).not.toHaveBeenCalled();
		conn.abort();
		push?.(enc.encode(''));
	});

	it('the server pings well inside the client stall window', () => {
		expect(SSE_KEEPALIVE_MS * 3).toBeLessThanOrEqual(SSE_STALL_MS);
	});
});

describe('qc realtime: polling the open chat', () => {
	it('reloads only when the newest message id changes', () => {
		const seen = new Map();
		expect(openChatChanged(seen, 'c1', 'm1')).toBe(false); // first look records
		expect(openChatChanged(seen, 'c1', 'm1')).toBe(false);
		expect(openChatChanged(seen, 'c1', 'm2')).toBe(true);
		expect(openChatChanged(seen, 'c1', 'm2')).toBe(false);
	});

	it('a load that already recorded the newest id means the next poll sees a new message', () => {
		const seen = new Map([['c1', 'm1']]);
		expect(openChatChanged(seen, 'c1', 'm2')).toBe(true);
	});

	it('an empty chat that gets its first message reloads', () => {
		const seen = new Map([['c1', null]]);
		expect(openChatChanged(seen, 'c1', 'm1')).toBe(true);
	});

	it('polls often enough to feel live', () => {
		expect(OPEN_CHAT_POLL_MS).toBeLessThanOrEqual(5_000);
	});
});

describe('sseManager keep-alive', () => {
	it('starts pinging when the first stream connects, with no caller needed', async () => {
		vi.useFakeTimers();
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const m = new SSEManager();
		const conn = { write: vi.fn() };
		m.addConnection(conn, 'u-ka');
		await vi.advanceTimersByTimeAsync(SSE_KEEPALIVE_MS + 1);
		expect(conn.write).toHaveBeenCalledWith(expect.stringMatching(/^: keep-alive \d+\n\n$/));
		m.removeConnection(conn);
		m.stopKeepAlive();
	});
});
