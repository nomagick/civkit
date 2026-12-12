
export function humanReadableDataSize(size: number | string | void) {
    if (size === undefined || size === null) {
        return '';
    }

    // parseInt() would read a number >= 1e21 through its exponential string form ('2.4e+27' -> 2).
    const parsed = typeof size === 'number' ? Math.trunc(size) : parseInt(size as any, 10);
    if (!parsed || !Number.isFinite(parsed)) {
        return `${size}`;
    }

    const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
    const i = Math.min(Math.floor(Math.log(Math.abs(parsed)) / Math.log(1024)), units.length - 1);
    const n = parsed / Math.pow(1024, i);
    return n.toFixed(2) + units[i];
}

export function formatDateUTC(date: Date) {
    return `${date.getUTCFullYear()}${(date.getUTCMonth() + 1).toString().padStart(2, '0')}${date
        .getUTCDate()
        .toString()
        .padStart(2, '0')}`;
}
