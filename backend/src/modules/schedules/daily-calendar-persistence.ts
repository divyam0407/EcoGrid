import type { Prisma } from '@prisma/client';

export type DailyCalendarPersistenceRow = {
  calendarDate: Date;
  workingDay: number;
  activityCode: string;
  sourceFilename: string;
  sourceTimezone: string;
  sourceRow: number;
};

export function toDailyCalendarCreateManyInput(
  row: DailyCalendarPersistenceRow,
  organizationId: string,
  importBatchId: string,
): Prisma.DailyAcademicCalendarRecordCreateManyInput {
  return {
    organizationId,
    calendarDate: row.calendarDate,
    workingDay: row.workingDay,
    activityCode: row.activityCode,
    sourceFilename: row.sourceFilename,
    sourceTimezone: row.sourceTimezone,
    sourceRow: row.sourceRow,
    importBatchId,
  };
}
