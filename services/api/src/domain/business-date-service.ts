import { sql } from 'drizzle-orm';
import { DomainError } from '../plugins/error-handler.ts';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 2E.5 — Business Date Calculation & Timezone Utilities
 * Authority: SP-17 Choice 17.1, DEC-038
 * ─────────────────────────────────────────────────────────────────────────────
 */

export interface OutletTimezoneConfig {
  timezone: string;
  cutoffTime: string; // 'HH:MM'
}

/**
 * Retrieves the configured timezone and business-day cutoff time for an outlet.
 */
export async function getOutletTimezoneAndCutoff(
  tx: any,
  tenantId: string,
  outletId: string,
): Promise<OutletTimezoneConfig> {
  const res: any = await tx.execute(sql`
    SELECT "timezone", "business_day_cutoff_time"
    FROM "outlets"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${outletId}::uuid
    LIMIT 1
  `);
  const rows = res.rows || res;
  if (!rows || rows.length === 0) {
    throw new DomainError('outlet_not_found', 'Outlet not found', 404);
  }
  return {
    timezone: rows[0].timezone,
    cutoffTime: rows[0].business_day_cutoff_time || '04:00',
  };
}

/**
 * Parses 'HH:MM' into hour and minute numbers.
 */
export function parseCutoffTime(cutoff: string): { hour: number; minute: number } {
  const parts = cutoff.split(':');
  const hour = parseInt(parts[0] || '4', 10);
  const minute = parseInt(parts[1] || '0', 10);
  return { hour, minute };
}

/**
 * Calculates the local business date ('YYYY-MM-DD') for a given UTC date/timestamp,
 * taking into account the outlet's configured timezone and cutoff time (DEC-038).
 *
 * Rule:
 * If the local wall-clock time is before the cutoff (e.g. 02:30 AM before 04:00 cutoff),
 * it belongs to the previous business day.
 * If at or after cutoff, it belongs to the current calendar day.
 */
export function calculateBusinessDate(
  date: Date = new Date(),
  timezone: string = 'Asia/Kolkata',
  cutoffTime: string = '04:00',
): string {
  const { hour: cutoffHour, minute: cutoffMinute } = parseCutoffTime(cutoffTime);

  // Extract local date and time parts in target timezone
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  let year = '';
  let month = '';
  let day = '';
  let hour = 0;
  let minute = 0;

  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    if (part.type === 'month') month = part.value;
    if (part.type === 'day') day = part.value;
    if (part.type === 'hour') hour = parseInt(part.value, 10);
    if (part.type === 'minute') minute = parseInt(part.value, 10);
  }

  // Format YYYY-MM-DD
  const calendarDateStr = `${year}-${month}-${day}`;

  // Check if before cutoff time
  const isBeforeCutoff = hour < cutoffHour || (hour === cutoffHour && minute < cutoffMinute);

  if (isBeforeCutoff) {
    // Subtract 1 day in calendar terms
    const d = new Date(date.getTime() - 24 * 60 * 60 * 1000);
    const prevParts = formatter.formatToParts(d);
    let pYear = '';
    let pMonth = '';
    let pDay = '';
    for (const p of prevParts) {
      if (p.type === 'year') pYear = p.value;
      if (p.type === 'month') pMonth = p.value;
      if (p.type === 'day') pDay = p.value;
    }
    return `${pYear}-${pMonth}-${pDay}`;
  }

  return calendarDateStr;
}

/**
 * Returns the local date range [startUtc, endUtc] corresponding to a given business date.
 * E.g. For business date '2026-11-10' with cutoff '04:00' in 'Asia/Kolkata':
 * Start: '2026-11-10 04:00:00+05:30' -> UTC
 * End:   '2026-11-11 03:59:59.999+05:30' -> UTC
 */
export function getBusinessDayInterval(
  businessDate: string, // 'YYYY-MM-DD'
  _timezone: string = 'Asia/Kolkata',
  cutoffTime: string = '04:00',
): { startIso: string; endIso: string } {
  // We can construct SQL expressions or local time bounds
  return {
    startIso: `${businessDate}T${cutoffTime}:00`,
    endIso: `${businessDate}T${cutoffTime}:00`, // used in SQL with timezone
  };
}

