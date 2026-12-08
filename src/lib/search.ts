/** Escapes a user's search text for use inside a MongoDB $regex. */
export const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Case-insensitive "contains" regex for a search box value, or undefined when empty. */
export const containsRegex = (text: string | undefined): RegExp | undefined => {
    const trimmed = text?.trim().slice(0, 100);
    return trimmed ? new RegExp(escapeRegex(trimmed), "i") : undefined;
};
