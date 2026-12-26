// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTransferQueueStore } from "./transferQueueStore";

import { DEFAULT_PARALLEL_TRANSFERS, useSftpSettingsStore } from "./sftpSettingsStore";
import { sftpMarkResume, sftpCancelTransfer } from "@/services/sftp";

const skipListeners = new Map<string, (path: string) => void>();
const { listeners, listen } = vi.hoisted(() => {
  const listeners = new Map<string, (v: never) => void>();
  const listen = (kind: string) => async (id: string, cb: (v: never) => void) => {
    listeners.set(`${kind}:${id}`, cb);
    return () => listeners.delete(`${kind}:${id}`);
  };
  return { listeners, listen };
});
const fire = <T,>(kind: string, id: string, v: T) => (listeners.get(`${kind}:${id}`) as (v: T) => void)(v);

vi.mock("@/services/sftp", () => ({
  sftpCancelTransfer: vi.fn(async () => {}),
  sftpMarkResume: vi.fn(async () => {}),
  onTransferProgress: vi.fn((id: string, cb: (v: never) => void) => listen("progress")(id, cb)),
  onTransferResumed: vi.fn((id: string, cb: (v: never) => void) => listen("resumed")(id, cb)),
  onTransferWaiting: vi.fn((id: string, cb: (v: never) => void) => listen("waiting")(id, cb)),
  onTransferAccel: vi.fn((id: string, cb: (v: never) => void) => listen("accel")(id, cb)),
  onTransferSkipped: vi.fn(async (id: string, cb: (path: string) => void) => {
    skipListeners.set(id, cb);
    return () => skipListeners.delete(id);
  }),
}));

const store = () => useTransferQueueStore.getState();

beforeEach(() => {
  useTransferQueueStore.setState({ transfers: [], pending: null });
});

describe("runTransfer owner", () => {
  it("leaves owner absent for a user-started transfer", async () => {
    await store().runTransfer("a.txt", "→", async () => {});
    expect(store().transfers[0].owner).toBeUndefined();
  });

  it("stamps the owner it was given", async () => {
    const owner = { clientId: "c-1", clientName: "Claude Code", since: 1 };
    await store().runTransfer("a.txt", "→", async () => {}, undefined, undefined, owner);
    expect(store().transfers[0].owner).toEqual(owner);
  });
});

describe("skipped names", () => {
  it("finishes done and lists every name the backend skipped", async () => {
    await store().runTransfer("logs", "←", async (tid) => {
      skipListeners.get(tid)!("/var/log/10:30.log");
      skipListeners.get(tid)!("/var/log/a\\b");
    });
    const [tr] = store().transfers;
    expect(tr.status).toBe("done");
    expect(tr.skipped).toEqual(["/var/log/10:30.log", "/var/log/a\\b"]);
    expect(skipListeners.has(tr.id)).toBe(false);
  });

  it("leaves skipped absent when nothing was skipped", async () => {
    await store().runTransfer("a.txt", "←", async () => {});
    expect(store().transfers[0].skipped).toBeUndefined();
  });
});

describe("retryTransfer", () => {
  it("re-runs a failed transfer under a new id and keeps the original row", async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce(undefined);
    await store().runTransfer("a.txt", "→", fn);
    const failed = store().transfers[0];
    expect(failed.status).toBe("error");

    store().retryTransfer(failed.id);
    await vi.waitFor(() => expect(store().transfers).toHaveLength(2));

    const [fresh, original] = store().transfers;
    expect(fresh.id).not.toBe(failed.id);
    expect(fresh.label).toBe("a.txt");
    expect(original.id).toBe(failed.id);
    expect(original.status).toBe("error");
    await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
  });

  it("carries the owner and tar mode onto the retry", async () => {
    const owner = { clientId: "c-1", clientName: "Claude Code", since: 1 };
    await store().runTransfer("a.txt", "→", vi.fn().mockRejectedValue(new Error("x")), undefined, "tar", owner);
    store().retryTransfer(store().transfers[0].id);
    await vi.waitFor(() => expect(store().transfers).toHaveLength(2));
    expect(store().transfers[0].owner).toEqual(owner);
    expect(store().transfers[0].accel).toBe("tar");
  });

  it("retries a cancelled transfer", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("cancelled by user"));
    await store().runTransfer("a.txt", "→", fn);
    expect(store().transfers[0].status).toBe("cancelled");
    store().retryTransfer(store().transfers[0].id);
    await vi.waitFor(() => expect(store().transfers).toHaveLength(2));
  });

  it("is a no-op on a running or finished transfer, and on an unknown id", async () => {
    await store().runTransfer("a.txt", "→", async () => {});
    expect(store().transfers[0].status).toBe("done");
    store().retryTransfer(store().transfers[0].id);
    store().retryTransfer("nope");
    expect(store().transfers).toHaveLength(1);
  });

  it("survives cap eviction when it is the oldest row in a full queue", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("x"));
    await store().runTransfer("oldest.txt", "→", fn);
    const oldest = store().transfers[0];
    for (let i = 0; i < 29; i++) {
      await store().runTransfer(`f${i}.txt`, "→", async () => {});
    }
    expect(store().transfers).toHaveLength(30);
    expect(store().transfers[store().transfers.length - 1].id).toBe(oldest.id);

    store().retryTransfer(oldest.id);
    await vi.waitFor(() => expect(store().transfers.some((t) => t.label === "oldest.txt" && t.id !== oldest.id)).toBe(true));

    expect(store().transfers).toHaveLength(30);
    expect(store().transfers.find((t) => t.id === oldest.id)).toBeDefined();
  });
});

describe("canRetry", () => {
  it("is true only for cancelled and error", async () => {
    await store().runTransfer("a.txt", "→", vi.fn().mockRejectedValue(new Error("x")));
    expect(store().canRetry(store().transfers[0].id)).toBe(true);
    expect(store().canRetry("nope")).toBe(false);
  });
});

describe("cancelTransfer", () => {
  it("refuses on a done transfer and leaves it done", async () => {
    await store().runTransfer("a.txt", "→", async () => {});
    const [tr] = store().transfers;
    expect(tr.status).toBe("done");

    expect(store().cancelTransfer(tr.id)).toBe(false);
    expect(store().transfers[0].status).toBe("done");
  });

  it("refuses on an unknown id", () => {
    expect(store().cancelTransfer("nope")).toBe(false);
  });

  it("cancels a running transfer and returns true", async () => {
    let releaseTransfer!: () => void;
    const gate = new Promise<void>((_, reject) => (releaseTransfer = () => reject(new Error("cancelled by user"))));
    const done = store().runTransfer("a.txt", "→", async () => gate);
    const [tr] = store().transfers;
    expect(tr.status).toBe("running");

    expect(store().cancelTransfer(tr.id)).toBe(true);
    expect(store().transfers[0].status).toBe("cancelled");
    releaseTransfer();
    await done;
  });
});

describe("canRetry after a cancel", () => {
  it("stays false until the transfer has settled", async () => {
    // Mirrors what the backend actually does on cancel: the in-flight fn
    // rejects with a "cancelled" error once released, same as cancelTransfer
    // itself never resolves the row directly.
    let releaseTransfer!: () => void;
    const gate = new Promise<void>((_, reject) => (releaseTransfer = () => reject(new Error("cancelled by user"))));
    const done = store().runTransfer("a.txt", "→", async () => gate);
    const [tr] = store().transfers;

    store().cancelTransfer(tr.id);
    // The row is labelled "cancelled" synchronously, but runTransfer's
    // finally hasn't run yet — the row is not settled, so it must not be
    // retryable while a writer could still be flushing to the destination.
    expect(store().transfers[0].status).toBe("cancelled");
    expect(store().canRetry(tr.id)).toBe(false);

    releaseTransfer();
    await done;
    expect(store().canRetry(tr.id)).toBe(true);
  });
});

describe("resume", () => {
  beforeEach(() => vi.mocked(sftpMarkResume).mockClear());

  it("marks a retry as a resume before running it again", async () => {
    const fn = vi.fn().mockRejectedValueOnce(new Error("link down")).mockResolvedValueOnce(undefined);
    await store().runTransfer("v.mp4", "→", fn);
    store().retryTransfer(store().transfers[0].id);
    await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
    const retriedId = fn.mock.calls[1][0];
    expect(sftpMarkResume).toHaveBeenCalledWith(retriedId);
    expect(vi.mocked(sftpMarkResume).mock.invocationCallOrder[0]).toBeLessThan(fn.mock.invocationCallOrder[1]);
  });

  it("does not mark a first run as a resume", async () => {
    await store().runTransfer("v.mp4", "→", async () => {});
    expect(sftpMarkResume).not.toHaveBeenCalled();
  });

  it("shows where a transfer resumed and while it waits for the link", async () => {
    const seen: object[] = [];
    await store().runTransfer("v.mp4", "→", async (tid) => {
      fire("waiting", tid, true);
      seen.push({ ...store().transfers[0] });
      fire("waiting", tid, false);
      fire("resumed", tid, 4_000_000_000);
      seen.push({ ...store().transfers[0] });
    });
    expect(store().transfers[0].status).toBe("done");
    expect(seen[0]).toMatchObject({ waiting: true, status: "running" });
    expect(seen[1]).toMatchObject({ waiting: false, resumedAt: 4_000_000_000, transferred: 4_000_000_000 });
  });

  it("measures speed from the resume point, not from zero", async () => {
    vi.useFakeTimers();
    let speed: number | undefined;
    try {
      await store().runTransfer("v.mp4", "→", async (tid) => {
        fire("resumed", tid, 4_000_000_000);
        fire("progress", tid, { transferred: 4_000_000_000, total: 5_000_000_000 });
        vi.advanceTimersByTime(2000);
        fire("progress", tid, { transferred: 4_020_000_000, total: 5_000_000_000 });
        speed = store().transfers[0].speed;
      });
    } finally {
      vi.useRealTimers();
    }
    expect(store().transfers[0].status).toBe("done");
    expect(speed).toBeCloseTo(10_000_000, -5);
  });

  it("switches the accel badge when the backend goes per file", async () => {
    await store().runTransfer("dir", "→", async (tid) => {
      fire("accel", tid, "perFile");
    }, undefined, "tar");
    expect(store().transfers[0].accel).toBe("perFile");
  });

  it("clears waiting once a transfer fails", async () => {
    await store().runTransfer("v.mp4", "→", async (tid) => {
      fire("waiting", tid, true);
      throw new Error("connection lost");
    });
    expect(store().transfers[0]).toMatchObject({ status: "error", waiting: false, error: "connection lost" });
  });
});

describe("parallel transfers", () => {
  beforeEach(() => useSftpSettingsStore.setState({ parallelTransfers: DEFAULT_PARALLEL_TRANSFERS }));

  it("shares four slots between directions and applies a changed limit to queued work", async () => {
    const releases: Array<() => void> = [];
    const work = () => new Promise<void>((resolve) => releases.push(resolve));
    const all = Promise.all(Array.from({ length: 7 }, (_, i) =>
      store().runTransfer(String(i), i % 2 ? "←" : "→", work)));
    await vi.waitFor(() => expect(releases).toHaveLength(4));
    expect(store().transfers.filter((t) => t.queued)).toHaveLength(3);
    useSftpSettingsStore.getState().setParallelTransfers(2);
    releases.splice(0, 3).forEach((finish) => finish());
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    useSftpSettingsStore.getState().setParallelTransfers(4);
    await vi.waitFor(() => expect(releases).toHaveLength(4));
    releases.forEach((finish) => finish());
    await all;
    expect(store().transfers.every((row) => row.status === "done")).toBe(true);
  });

  it("lets a detached transfer stay open without taking a slot or its label", async () => {
    useSftpSettingsStore.setState({ parallelTransfers: 1 });
    let release!: () => void;
    const open = store().runTransfer("report.pdf", "→", () => new Promise<void>((resolve) => { release = resolve; }), undefined, undefined, undefined, { detached: true });
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(store().transfers[0].queued).toBe(false);
    const sftp = vi.fn();
    await store().runTransfer("other.txt", "→", sftp);
    expect(sftp).toHaveBeenCalledTimes(1);
    const same = vi.fn();
    await store().runTransfer("report.pdf", "→", same);
    expect(same).toHaveBeenCalledTimes(1);
    release();
    await open;
  });

  it("keeps a large waiting selection cancellable without starting its I/O", async () => {
    useSftpSettingsStore.setState({ parallelTransfers: 1 });
    let release!: () => void;
    const first = store().runTransfer("first", "→", () => new Promise<void>((resolve) => { release = resolve; }));
    const write = vi.fn();
    const files = Array.from({ length: 40 }, (_, i) => store().runTransfer(String(i), "→", write));
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(store().transfers).toHaveLength(41);
    vi.mocked(sftpCancelTransfer).mockClear();
    store().cancelAll();
    release();
    await Promise.all([first, ...files]);
    expect(write).not.toHaveBeenCalled();
    expect(sftpCancelTransfer).toHaveBeenCalledTimes(1);
    expect(store().transfers).toHaveLength(30);
    expect(store().transfers.every((row) => row.status === "cancelled")).toBe(true);
  });

  it("serializes colliding names and frees the slot after failure", async () => {
    let fail!: () => void;
    const first = store().runTransfer("File", "→", () => new Promise<void>((_, reject) => { fail = reject; }));
    const next = vi.fn();
    const second = store().runTransfer("file", "→", next);
    await vi.waitFor(() => expect(fail).toBeDefined());
    expect(next).not.toHaveBeenCalled();
    fail();
    await Promise.all([first, second]);
    expect(next).toHaveBeenCalledOnce();
  });
});

describe("once rows", () => {
  it("offer no retry whether they fail or are cancelled", async () => {
    await store().runTransfer("a.pdf", "→", async () => { throw new Error("refused"); }, undefined, undefined, undefined, { detached: true, once: true });
    let release!: () => void;
    const open = store().runTransfer("b.pdf", "→", () => new Promise<void>((_, reject) => { release = () => reject(new Error("Transfer cancelled")); }), undefined, undefined, undefined, { once: true });
    await vi.waitFor(() => expect(release).toBeDefined());
    store().cancelTransfer(store().transfers[0].id);
    release();
    await open;
    expect(store().transfers.map((row) => row.status)).toEqual(["cancelled", "error"]);
    for (const row of store().transfers) expect(store().canRetry(row.id)).toBe(false);
    store().retryTransfer(store().transfers[1].id);
    expect(store().transfers).toHaveLength(2);
  });
});

describe("progress from the work itself", () => {
  it("updates the row and restarts the speed when a later step counts from zero", async () => {
    vi.useFakeTimers();
    const seen: object[] = [];
    try {
      await store().runTransfer("a.pdf", "→", async (_tid, progress) => {
        progress({ transferred: 0, total: 100 });
        vi.advanceTimersByTime(1000);
        progress({ transferred: 100, total: 100 });
        seen.push({ ...store().transfers[0] });
        progress({ transferred: 0, total: 0 });
        seen.push({ ...store().transfers[0] });
      });
    } finally {
      vi.useRealTimers();
    }
    expect(seen[0]).toMatchObject({ transferred: 100, total: 100, speed: 100 });
    expect(seen[1]).toMatchObject({ transferred: 0, total: 0, speed: undefined });
  });
});
