import { readFile } from 'fs/promises';
import { extname } from 'path';
import { Workbook } from 'exceljs';
import { canonicalizeRow, rowToPosition } from './traccar-normalize';
import { RawPosition } from './raw-position';

/** Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    const src = text.replace(/^﻿/, '');
    const delimiter = detectDelimiter(src);
    for (let i = 0; i < src.length; i++) {
        const c = src[i];
        if (quoted) {
            if (c === '"' && src[i + 1] === '"') {
                field += '"';
                i++;
            } else if (c === '"') {
                quoted = false;
            } else {
                field += c;
            }
            continue;
        }
        if (c === '"') quoted = true;
        else if (c === delimiter) {
            row.push(field);
            field = '';
        } else if (c === '\n' || c === '\r') {
            if (c === '\r' && src[i + 1] === '\n') i++;
            row.push(field);
            if (row.some((f) => f !== '')) rows.push(row);
            row = [];
            field = '';
        } else field += c;
    }
    row.push(field);
    if (row.some((f) => f !== '')) rows.push(row);
    return rows;
}

function detectDelimiter(text: string): string {
    const firstLine = text.slice(0, text.search(/\r?\n|$/));
    const counts = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length] as const);
    return counts.sort((a, b) => b[1] - a[1])[0][0];
}

export interface ParsedExport {
    positions: RawPosition[];
    // Distinct values of the "protocol" column, used to pick the device.
    protocols: string[];
    unreadableRows: number;
}

function toParsed(table: unknown[][], timeZone: string): ParsedExport {
    const headerIndex = table.findIndex((r) =>
        r.some((c) => typeof c === 'string' && /fix\s*time/i.test(c)),
    );
    if (headerIndex < 0) throw new Error('No "Fix Time" column found — is this a Traccar Positions export?');
    const headers = table[headerIndex].map((h) => String(h ?? ''));
    const positions: RawPosition[] = [];
    const protocols = new Set<string>();
    let unreadableRows = 0;
    for (const cells of table.slice(headerIndex + 1)) {
        const row = canonicalizeRow(headers, cells);
        if (typeof row.protocol === 'string' && row.protocol.trim()) protocols.add(row.protocol.trim().toLowerCase());
        const p = rowToPosition(row, timeZone);
        if (p) positions.push(p);
        else unreadableRows += 1;
    }
    return { positions, protocols: [...protocols], unreadableRows };
}

function cellValue(v: unknown): unknown {
    if (v && typeof v === 'object' && !(v instanceof Date)) {
        const o = v as { result?: unknown; text?: unknown; richText?: Array<{ text: string }> };
        if (o.result !== undefined) return o.result;
        if (o.richText) return o.richText.map((r) => r.text).join('');
        if (o.text !== undefined) return o.text;
    }
    return v;
}

/** Read a Traccar "Reports → Positions" export (.csv or .xlsx). */
export async function readExportFile(path: string, timeZone: string): Promise<ParsedExport> {
    const ext = extname(path).toLowerCase();
    if (ext === '.csv') {
        return toParsed(parseCsv(await readFile(path, 'utf8')), timeZone);
    }
    if (ext === '.xlsx') {
        const wb = new Workbook();
        await wb.xlsx.readFile(path);
        const sheet = wb.worksheets[0];
        if (!sheet) throw new Error('The workbook has no sheets');
        const table: unknown[][] = [];
        sheet.eachRow({ includeEmpty: false }, (row) => {
            const values = row.values as unknown[];
            table.push(values.slice(1).map(cellValue));
        });
        return toParsed(table, timeZone);
    }
    throw new Error(`Unsupported file type ${ext} (expected .csv or .xlsx)`);
}
