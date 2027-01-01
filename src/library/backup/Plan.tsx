import { useState } from "react";
import { CalendarClock, LockKeyhole, Archive } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Mode, Preferences } from "./session";

export function Plan({
  prefs,
  save,
  cancel,
}: {
  prefs: Preferences;
  save: (prefs: Preferences) => void;
  cancel: () => void;
}) {
  const [draft, set] = useState(prefs);
  const [interval, choose] = useState(
    [0, 24, 168].includes(prefs.intervalHours) ? prefs.intervalHours : -1,
  );
  function patch(values: Partial<Preferences>) {
    set((current) => ({ ...current, ...values }));
  }
  return (
    <form
      className="bu-plan"
      onSubmit={(e) => {
        e.preventDefault();
        save(draft);
      }}
    >
      <div className="bu-group">
        <h3>
          <Archive />
          Backup contents
        </h3>
        <label className="bu-field">
          Default mode
          <select
            value={draft.mode}
            onChange={(e) => patch({ mode: e.target.value as Mode })}
          >
            <option value="incremental">Incremental</option>
            <option value="full">Full</option>
          </select>
        </label>
        <p>
          {draft.mode === "incremental"
            ? "Reuse unchanged originals with hard links when supported. Otherwise, copy them. Each recovery point restores independently."
            : "Write an independent copy of the catalog and files at every backup."}
        </p>
        <label className="bu-check">
          <input
            type="checkbox"
            checked={draft.caches}
            onChange={(e) => patch({ caches: e.target.checked })}
          />
          Include regenerable caches
        </label>
        <p>
          Originals, Trash, edits and irreplaceable previews are always
          included. Device permissions and shared AI models stay here.
        </p>
      </div>
      <div className="bu-group">
        <h3>
          <CalendarClock />
          Schedule
        </h3>
        <label className="bu-field">
          Frequency
          <select
            value={interval}
            onChange={(e) => {
              const h = Number(e.target.value);
              choose(h);
              patch({ intervalHours: h === -1 ? 12 : h });
            }}
          >
            <option value={0}>Off</option>
            <option value={24}>Daily</option>
            <option value={168}>Weekly</option>
            <option value={-1}>Custom interval</option>
          </select>
        </label>
        {interval === -1 && (
          <label className="bu-field">
            Interval in hours
            <input
              type="number"
              min={1}
              max={8760}
              required
              value={draft.intervalHours || ""}
              onChange={(e) => patch({ intervalHours: Number(e.target.value) })}
            />
          </label>
        )}
        {interval !== 0 && (
          <label className="bu-check">
            <input
              type="checkbox"
              checked={draft.remind}
              onChange={(e) => patch({ remind: e.target.checked })}
            />
            Remind me instead of backing up
          </label>
        )}
        <p>
          Runs while this library is open. If overdue, the next backup or
          reminder starts when you return to the library.
        </p>
        <h3>
          <LockKeyhole />
          Retention
        </h3>
        <label className="bu-field">
          Points to keep
          <input
            type="number"
            min={0}
            max={1000}
            required
            defaultValue={draft.keep}
            onChange={(e) => patch({ keep: Number(e.target.value) })}
          />
        </label>
        <p>
          {draft.keep
            ? "Older unpinned points may be removed after a verified backup. The last verified point is protected."
            : "Zero keeps all recovery points. Pin important backups to protect them from later cleanup."}
        </p>
      </div>
      <div className="bu-actions">
        <button type="button" className="secondary" onClick={cancel}>
          Cancel
        </button>
        <Button type="submit" disabled={!prefs.destination && interval !== 0}>
          Save plan
        </Button>
      </div>
    </form>
  );
}
