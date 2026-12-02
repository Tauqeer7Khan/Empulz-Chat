import { z } from "zod";

export const calendarEventAttendeeSchema = z.object({
  email: z.string().optional(),
  displayName: z.string().optional(),
  responseStatus: z.string().optional(),
  self: z.boolean().optional(),
});
export type CalendarEventAttendeeDto = z.infer<typeof calendarEventAttendeeSchema>;

export const userCalendarConnectionStatusSchema = z.object({
  connected: z.boolean(),
  id: z.string().uuid().nullable(),
  googleEmail: z.string().email().nullable(),
  workspaceId: z.string().uuid().nullable(),
  lastSyncedAt: z.string().nullable(),
  remindersEnabled: z.boolean(),
  reminderLeadMinutes: z.number().int().min(1).max(1440),
  reminderSoundEnabled: z.boolean(),
  dailyDigestEnabled: z.boolean(),
  dailyDigestTime: z.string(),
  dailyDigestTimezone: z.string(),
});
export type UserCalendarConnectionStatusDto = z.infer<typeof userCalendarConnectionStatusSchema>;

export const updateCalendarPreferencesSchema = z
  .object({
    remindersEnabled: z.boolean().optional(),
    reminderLeadMinutes: z.number().int().min(1).max(1440).optional(),
    reminderSoundEnabled: z.boolean().optional(),
    dailyDigestEnabled: z.boolean().optional(),
    dailyDigestTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be in HH:MM 24-hour format")
      .optional(),
    dailyDigestTimezone: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
export type UpdateCalendarPreferencesInput = z.infer<typeof updateCalendarPreferencesSchema>;

export const calendarEventDtoSchema = z.object({
  id: z.string().uuid(),
  connectionId: z.string().uuid(),
  googleEventId: z.string(),
  summary: z.string(),
  description: z.string().nullable(),
  location: z.string().nullable(),
  meetingLink: z.string().nullable(),
  startTime: z.string(),
  endTime: z.string(),
  isAllDay: z.boolean(),
  status: z.string(),
  attendees: z.array(calendarEventAttendeeSchema),
  reminderSentAt: z.string().nullable(),
  lastDigestDate: z.string().nullable(),
});
export type CalendarEventDto = z.infer<typeof calendarEventDtoSchema>;

export const calendarDailyDigestPreviewSchema = z.object({
  date: z.string(),
  timezone: z.string(),
  totalEvents: z.number().int(),
  events: z.array(calendarEventDtoSchema),
  summaryText: z.string(),
});
export type CalendarDailyDigestPreviewDto = z.infer<typeof calendarDailyDigestPreviewSchema>;
