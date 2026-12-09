import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLiveChangesHub, reconnectDelayMs, type EventSourceLike, type LiveChange } from "./live-changes-hub";

/** EventSource giả: test tự bắn "ready", "change", lỗi (kèm readyState) */
class FakeSource implements EventSourceLike {
  readyState = 0;
  onerror: ((e: never) => void) | null = null;
  closed = false;
  handlers = new Map<string, (e: { data?: string }) => void>();
  addEventListener(type: string, h: (e: { data?: string }) => void) {
    this.handlers.set(type, h);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  fire(type: string, data?: string) {
    this.handlers.get(type)?.({ data });
  }
  /** Máy chủ trả mã lỗi (409, 502...): trình duyệt đóng hẳn */
  failHttp() {
    this.readyState = 2;
    this.onerror?.({} as never);
  }
  /** Rớt mạng: trình duyệt tự nối lại */
  dropNetwork() {
    this.readyState = 0;
    this.onerror?.({} as never);
  }
}

function setup() {
  const sources: FakeSource[] = [];
  const timers: Array<{ f: () => void; ms: number; cleared: boolean }> = [];
  const hub = createLiveChangesHub({
    open: () => {
      const s = new FakeSource();
      sources.push(s);
      return s;
    },
    setTimer: (f, ms) => {
      const t = { f, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => void ((t as { cleared: boolean }).cleared = true),
  });
  const got: LiveChange[] = [];
  const runTimer = () => {
    const t = timers.find((x) => !x.cleared && !("ran" in x));
    assert.ok(t, "phải có hẹn giờ nối lại");
    Object.assign(t, { ran: true });
    t.f();
    return t.ms;
  };
  return { hub, sources, timers, got, runTimer };
}

describe("kênh tự cập nhật: tự nối lại", () => {
  it("máy chủ trả 409 (chưa có nick) thì 2 giây sau tự mở lại; nối được thì báo \"all\" để tải bù", () => {
    const s = setup();
    s.hub.subscribe((c) => s.got.push(c));
    assert.equal(s.sources.length, 1);
    s.sources[0]!.failHttp();
    assert.equal(s.sources[0]!.closed, true);
    assert.equal(s.runTimer(), 2000);
    assert.equal(s.sources.length, 2, "đã mở kết nối mới");
    s.sources[1]!.fire("ready");
    assert.deepEqual(s.got, ["all"]);
    s.sources[1]!.fire("change", JSON.stringify({ threadIds: ["823677926915885482"] }));
    assert.deepEqual(s.got, ["all", ["823677926915885482"]]);
  });

  it("thời gian chờ giãn dần 2, 4, 8, 16 rồi tối đa 30 giây; nối được thì đếm lại từ đầu", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(reconnectDelayMs), [2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    const s = setup();
    s.hub.subscribe(() => {});
    const waits: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      s.sources.at(-1)!.failHttp();
      waits.push(s.runTimer());
    }
    assert.deepEqual(waits, [2000, 4000, 8000, 16000]);
    s.sources.at(-1)!.fire("ready");
    s.sources.at(-1)!.failHttp();
    assert.equal(s.runTimer(), 2000);
  });

  it("rớt mạng thì để trình duyệt tự nối lại (không mở thêm); không còn ai nghe thì không nối lại", () => {
    const s = setup();
    const off = s.hub.subscribe(() => {});
    s.sources[0]!.dropNetwork();
    assert.equal(s.timers.length, 0);
    assert.equal(s.sources.length, 1);
    s.sources[0]!.failHttp();
    off();
    assert.ok(s.timers.every((t) => t.cleared), "bỏ hẹn giờ khi không còn ai nghe");
  });

  it("tab mở lại: nối ngay, không đợi hết thời gian chờ", () => {
    const s = setup();
    s.hub.subscribe(() => {});
    s.sources[0]!.failHttp();
    s.hub.reconnectNow();
    assert.equal(s.sources.length, 2);
    assert.ok(s.timers[0]!.cleared);
  });
});
