export function round2(value: number): number {
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}

export function parseLimit(raw: unknown, fallback = 100, max = 2000): number {
    let n: number;
    if (typeof raw === 'number') {
        if (!Number.isInteger(raw)) return fallback;
        n = raw;
    } else if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!/^-?\d+$/.test(trimmed)) return fallback;
        n = Number.parseInt(trimmed, 10);
    } else {
        return fallback;
    }
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(n, max);
}
