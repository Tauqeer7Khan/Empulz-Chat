import { Settings } from "lucide-react";
import { MEETING_SWITCHABLE_USERS } from "./meetingService";
import type { MeetingPreviewState } from "./meetingTypes";
import { useUpcomingMeeting } from "./useUpcomingMeeting";

const meetingStates: Array<{ value: MeetingPreviewState; label: string }> = [
  { value: "live", label: "Live clock" },
  { value: "upcoming-far", label: "Upcoming - more than 15 min" },
  { value: "upcoming-soon", label: "Upcoming - under 15 min" },
  { value: "in-progress", label: "In progress" },
  { value: "snoozed", label: "Snoozed" },
  { value: "muted", label: "Muted" },
  { value: "ended", label: "Ended" },
];

export function PreviewTools() {
  const { previewUserId, setPreviewUserId, isInvited, previewState, setPreview } =
    useUpcomingMeeting();

  if (!import.meta.env.DEV) return null;

  return (
    <details className="preview-tools">
      <summary aria-label="Open prototype preview controls">
        <Settings size={15} aria-hidden="true" />
        <span>Preview</span>
      </summary>
      <div className="preview-panel">
        <div className="preview-panel-title">
          <span className="meeting-eyebrow">LOCAL PREVIEW</span>
          <p>Switch the mock user or test UI states without reloading.</p>
        </div>
        <label className="preview-field">
          <span>Current user</span>
          <select
            value={previewUserId ?? ""}
            onChange={(event) => setPreviewUserId(event.currentTarget.value || null)}
          >
            <option value="">Signed-in user (default)</option>
            {MEETING_SWITCHABLE_USERS.map((user) => (
              <option key={user.id} value={user.id}>
                {user.name}
              </option>
            ))}
          </select>
        </label>
        {isInvited && (
          <label className="preview-field">
            <span>Meeting state</span>
            <select
              value={previewState}
              onChange={(event) => setPreview(event.currentTarget.value as MeetingPreviewState)}
            >
              {meetingStates.map((state) => (
                <option key={state.value} value={state.value}>
                  {state.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </details>
  );
}
