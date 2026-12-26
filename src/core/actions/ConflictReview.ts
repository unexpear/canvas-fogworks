/**
 * @module ConflictReview
 * @description Collect explicit merge decisions during a dry run and reject incomplete resolutions before commit.
 */
export type ConflictChoices = Readonly<Record<string, string>>;
export interface ConflictRow {
    key: string;
    title: string;
    detail: string;
    options: { value: string; label: string }[];
    /** Only ordinary field edits may be selected in bulk. */
    field?: boolean;
    base?: string;
    local?: string;
    incoming?: string;
}

/** One planning pass. Default choices are for discovering further conflicts only. */
export class ConflictReview {
    readonly rows: ConflictRow[] = [];
    private pending = 0;
    private keys = new Set<string>();

    constructor(private readonly choices: ConflictChoices = {}) {}

    choose(row: ConflictRow): string {
        if (this.keys.has(row.key) || !row.options.length) throw new Error("Ambiguous conflict. Review the source again.");
        this.keys.add(row.key);
        this.rows.push(row);
        const value = Object.prototype.hasOwnProperty.call(this.choices, row.key) ? this.choices[row.key] : undefined;
        if (value && row.options.some(option => option.value === value)) return value;
        this.pending++;
        return row.options[0].value;
    }

    requireResolved() {
        if (this.pending) throw new Error(`Review ${this.pending} unresolved conflict${this.pending === 1 ? "" : "s"} before applying changes.`);
    }
}
