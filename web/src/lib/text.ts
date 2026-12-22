/** A non-breaking space: the line may not end there. */
export const NB = '\u00a0';

/** A number and its unit, kept on one line: "64 MB", "15,084 triangles". */
export const qty = (n: number | string, unit: string) => `${n}${NB}${unit}`;

/** Values that read as one, kept on one line: a size "20 × 20 × 20" or a point "(1.4, 0.0, 13.5)". */
export const together = (values: (number | string)[], by: string) => values.join(by.replaceAll(' ', NB));
