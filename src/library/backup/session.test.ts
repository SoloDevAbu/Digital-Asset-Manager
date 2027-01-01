import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { BackupSession, type Preferences } from "./session";
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    constructor(public onmessage: unknown) {}
  },
}));
const hour = 3_600_000;
const mock = vi.mocked(invoke);
function plan(patch: Partial<Preferences> = {}) {
  return {
    prefs: {
      destination: "/Backups",
      intervalHours: 24,
      remind: false,
      last: Date.now() / 1000,
      mode: "incremental",
      caches: false,
      keep: 5,
      lastError: "",
      ...patch,
    },
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});
test("off schedules have no running timer or repository scan", async () => {
  mock.mockResolvedValue(plan({ intervalHours: 0 }));
  const detach = new BackupSession(1).start(true);
  await vi.advanceTimersByTimeAsync(365 * 24 * hour);
  expect(mock).toHaveBeenCalledExactlyOnceWith(
    "backup_action",
    expect.objectContaining({ action: "settings", session: 1 }),
  );
  expect(vi.getTimerCount()).toBe(0);
  detach();
});
test("a missed deadline makes one attempt and backs off while disconnected", async () => {
  const session = new BackupSession(4);
  mock
    .mockResolvedValueOnce(plan({ last: 0 }))
    .mockRejectedValueOnce("Drive disconnected")
    .mockImplementation(async () => plan());
  const detach = session.start(true);
  await vi.advanceTimersByTimeAsync(hour - 1);
  expect(mock).toHaveBeenCalledTimes(2);
  expect(session.read().notice).toBe("Backup needs attention");
  await vi.advanceTimersByTimeAsync(1);
  expect(mock).toHaveBeenLastCalledWith(
    "backup_action",
    expect.objectContaining({ session: 4, action: "scheduled" }),
  );
  expect(mock).toHaveBeenCalledTimes(3);
  expect(session.read().notice).toBeUndefined();
  await vi.advanceTimersByTimeAsync(24 * hour);
  expect(mock).toHaveBeenCalledTimes(4);
  detach();
  expect(vi.getTimerCount()).toBe(0);
});
test("reminders after a long custom interval never start a backup", async () => {
  const session = new BackupSession(1);
  mock.mockResolvedValue(plan({ intervalHours: 8760, remind: true }));
  const detach = session.start(true);
  await vi.advanceTimersByTimeAsync(8760 * hour - 1);
  expect(session.read().notice).toBeUndefined();
  await vi.advanceTimersByTimeAsync(hour);
  expect(session.read().notice).toBe("Backup due");
  expect(mock).toHaveBeenCalledTimes(1);
  detach();
});
test("late preferences and progress do not follow a new library", async () => {
  const old = new BackupSession(42);
  mock.mockResolvedValue(plan({ last: 0 }));
  old.start(true)();
  const next = new BackupSession(43);
  const detach = next.start(false);
  await vi.advanceTimersByTimeAsync(24 * hour);
  expect(mock).toHaveBeenCalledTimes(1);
  expect(old.read().prefs).toBeUndefined();
  const result = next.run("full");
  detach();
  await result;
  expect(next.read().prefs).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});
test("a failed verification invalidates the displayed status", async () => {
  const service = new BackupSession(7);
  mock.mockResolvedValueOnce({ ...plan({intervalHours:0}), points: [{id:"a",status:"verified"}] }).mockRejectedValueOnce("Checksum mismatch");
  const close = service.open();
  await vi.advanceTimersByTimeAsync(0);
  await service.run("verify", {id:"a"});
  expect(service.read().view?.points[0].status).toBe("damaged");
  close();
});
