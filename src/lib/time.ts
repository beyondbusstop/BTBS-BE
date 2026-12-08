// Lagos is UTC+1 all year (no daylight saving), so day boundaries can be
// computed with a fixed offset instead of a timezone library.
export const LAGOS_TIMEZONE = "Africa/Lagos";
const LAGOS_OFFSET_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Start of the Lagos calendar day containing `date`, as a UTC instant. */
export const startOfLagosDay = (date: Date): Date => {
    const shifted = date.getTime() + LAGOS_OFFSET_MS;
    return new Date(shifted - (shifted % DAY_MS) - LAGOS_OFFSET_MS);
};

/** YYYY-MM-DD for the Lagos calendar day containing `date`. */
export const lagosDateString = (date: Date): string =>
    new Date(date.getTime() + LAGOS_OFFSET_MS).toISOString().slice(0, 10);

export const addDays = (date: Date, days: number): Date => new Date(date.getTime() + days * DAY_MS);

export const formatLagosTime = (date: Date): string =>
    date.toLocaleString("en-NG", {
        timeZone: LAGOS_TIMEZONE,
        hour: "numeric",
        minute: "2-digit",
        day: "numeric",
        month: "short",
    });
