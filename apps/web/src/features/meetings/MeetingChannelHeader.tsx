import { Clock, Video, Volume2 } from "lucide-react";
import { formatMeetingTime, MeetingAttendeeAvatar } from "./MeetingBanner";
import type { MeetingReminder } from "./meetingTypes";

type MeetingChannelHeaderProps = {
  meeting: MeetingReminder;
  onUnmute: () => void;
  onJoin: () => void;
};

export function MeetingChannelHeader({ meeting, onUnmute, onJoin }: MeetingChannelHeaderProps) {
  return (
    <section className="meeting-channel-details" aria-label="Meeting details">
      <div className="meeting-channel-details-inner">
        <div className="meeting-channel-copy">
          <span className="meeting-eyebrow">MEETING DETAILS</span>
          <h2>{meeting.title}</h2>
          <div className="meeting-channel-meta">
            <span>
              <Clock size={14} aria-hidden="true" /> {formatMeetingTime(meeting.startsAt)} -{" "}
              {formatMeetingTime(meeting.endsAt)} ({meeting.timezone})
            </span>
            <span className="meeting-channel-attendees">
              <span className="meeting-avatar-stack" aria-hidden="true">
                {meeting.attendees.map((attendee) => (
                  <MeetingAttendeeAvatar key={attendee.id} user={attendee} />
                ))}
              </span>
              {meeting.attendees.map((attendee) => attendee.name).join(", ")}
            </span>
          </div>
        </div>
        <div className="meeting-channel-actions">
          {meeting.isMuted && (
            <button className="meeting-btn meeting-btn-secondary" type="button" onClick={onUnmute}>
              <Volume2 size={15} aria-hidden="true" />
              Unmute meeting
            </button>
          )}
          <a
            className="meeting-btn meeting-btn-primary"
            href={meeting.meetUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onJoin}
          >
            <Video size={16} aria-hidden="true" />
            Join Google Meet
          </a>
        </div>
      </div>
    </section>
  );
}
