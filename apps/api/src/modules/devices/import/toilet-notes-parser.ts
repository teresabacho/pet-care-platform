import { wallTimeToUtc } from './zoned-time';

export interface ToiletNote {
    occurredAt: Date;
    note: string | null;
    line: number;
}

export interface ParsedToiletNotes {
    notes: ToiletNote[];
    // Lines that contain a time but no date could be resolved for them.
    undatedLines: number[];
}

// Accepted (one event per line, blank lines and "#" comments ignored):
//   2026-11-10                      ← date line, applies to the lines below
//   10.11.2026                      ← same, dd.mm.yyyy
//   14:32 туалет                    ← time + optional note
//   2026-11-10 14:32 туалет пісяв   ← full date-time + note
//   2026-11-10,14:32,туалет         ← CSV: date, time, note
// The default date comes from the file name (YYYY-MM-DD_...) when present.
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const DMY_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/;
const TIME = /^(\d{1,2})[:.](\d{2})(?::(\d{2}))?(?!\d)/;
const HEADER = /^(date|дата)\b/i;

interface Ymd {
    year: number;
    month: number;
    day: number;
}

function takeDate(s: string): { date: Ymd; rest: string } | null {
    let m = ISO_DATE.exec(s);
    if (m) return { date: { year: +m[1], month: +m[2], day: +m[3] }, rest: s.slice(m[0].length) };
    m = DMY_DATE.exec(s);
    if (m) return { date: { year: +m[3], month: +m[2], day: +m[1] }, rest: s.slice(m[0].length) };
    return null;
}

export function dateFromFileName(fileName: string): Ymd | null {
    const m = /(\d{4})-(\d{2})-(\d{2})/.exec(fileName);
    return m ? { year: +m[1], month: +m[2], day: +m[3] } : null;
}

export function parseToiletNotes(text: string, timeZone: string, defaultDate: Ymd | null): ParsedToiletNotes {
    const notes: ToiletNote[] = [];
    const undatedLines: number[] = [];
    let current = defaultDate;
    text.replace(/^﻿/, '')
        .split(/\r?\n/)
        .forEach((raw, idx) => {
            const lineNo = idx + 1;
            let s = raw.trim();
            if (!s || s.startsWith('#') || HEADER.test(s)) return;
            const d = takeDate(s);
            let date = current;
            if (d) {
                date = d.date;
                s = d.rest.replace(/^[\s,;T]+/, '');
                if (!s) {
                    current = d.date;
                    return;
                }
            }
            const t = TIME.exec(s);
            if (!t) return;
            if (!date) {
                undatedLines.push(lineNo);
                return;
            }
            const note = s
                .slice(t[0].length)
                .replace(/^[\s,;\-–—]+/, '')
                .trim();
            notes.push({
                occurredAt: wallTimeToUtc(
                    { ...date, hour: +t[1], minute: +t[2], second: t[3] ? +t[3] : 0 },
                    timeZone,
                ),
                note: note || null,
                line: lineNo,
            });
        });
    return { notes, undatedLines };
}
