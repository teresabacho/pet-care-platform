import { randomInt } from 'crypto';

/**
 * One-time claim code printed on the box / in the QR next to the IMEI.
 * 8 symbols from 31 unambiguous ones (no 0/O, 1/I/L): 31^8 ≈ 8.5·10^11 ≈ 2^39.6 combinations.
 * With at most CLAIM_MAX_FAILURES_PER_USER guesses per account per window and
 * CLAIM_MAX_FAILURES_PER_DEVICE per device per hour, guessing is hopeless, while a person types it
 * in a few seconds. Stored only as a bcrypt hash.
 */
export const CLAIM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CLAIM_CODE_LENGTH = 8;

export function generateClaimCode(): string {
    let s = '';
    for (let i = 0; i < CLAIM_CODE_LENGTH; i++) s += CLAIM_CODE_ALPHABET[randomInt(CLAIM_CODE_ALPHABET.length)];
    return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Accepts "abcd efgh", "ABCD-EFGH", "abcdefgh" → "ABCDEFGH". Returns null if it cannot be a code. */
export function normalizeClaimCode(input: string): string | null {
    const s = input.toUpperCase().replace(/[\s-]/g, '');
    if (s.length !== CLAIM_CODE_LENGTH) return null;
    for (const ch of s) if (!CLAIM_CODE_ALPHABET.includes(ch)) return null;
    return s;
}
