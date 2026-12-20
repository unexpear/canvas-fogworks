/** @module InputActions @description Host-independent named input bindings with held/pressed/released edges and focus-reset semantics. */
export type ActionBindings = Readonly<Record<string, readonly string[]>>;
export class InputActions {
    private keyActions = new Map<string, string[]>();
    private keys = new Set<string>();
    private sources = new Map<string, Set<string>>();
    // Count each physical key or device once. Only the first press and final release emit edges.
    private holds = new Map<string, number>();
    private presses = new Set<string>();
    private releases = new Set<string>();
    constructor(bindings: ActionBindings) { this.rebind(bindings); }
    rebind(bindings: ActionBindings): void {
        const entries = Object.entries(bindings);
        if (entries.length > 64 || entries.some(([name, codes]) => !/^[a-z][a-zA-Z0-9_-]{0,63}$/.test(name)
            || !Array.isArray(codes) || codes.length > 8 || codes.some(code => !/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(code)))) throw new Error("Invalid input action bindings.");
        this.clear();
        this.holds.clear();
        this.keyActions.clear();
        for (const [name, codes] of entries) {
            this.holds.set(name, 0);
            for (const code of new Set(codes)) {
                const names = this.keyActions.get(code);
                if (names) names.push(name);
                else this.keyActions.set(code, [name]);
            }
        }
    }
    setKey(code: string, down: boolean, repeat = false): boolean {
        const matched = this.keyActions.get(code);
        if (!matched) return false;
        // Keep a bound repeat out of editor shortcuts. After a reset, only a fresh press
        // can restart movement or produce another interaction.
        if ((down && repeat) || down === this.keys.has(code)) return true;
        if (down) this.keys.add(code); else this.keys.delete(code);
        for (const name of matched) this.adjust(name, down);
        return true;
    }
    /** Replace one device's entire state. Retained actions stay down across samples. */
    setSource(source: string, names: readonly string[]): void {
        const previous = this.sources.get(source);
        if (!previous && !names.length) return;
        const next = new Set(names.filter(name => this.holds.has(name)));
        if (previous) for (const name of previous) if (!next.has(name)) this.adjust(name, false);
        for (const name of next) if (!previous?.has(name)) this.adjust(name, true);
        if (next.size) this.sources.set(source, next);
        else this.sources.delete(source);
    }
    private adjust(name: string, down: boolean): void {
        const count = this.holds.get(name)!;
        this.holds.set(name, count + (down ? 1 : -1));
        if (down && count === 0) this.presses.add(name);
        if (!down && count === 1) this.releases.add(name);
    }
    held(name: string): boolean { return (this.holds.get(name) ?? 0) > 0; }
    pressed(name: string): boolean { const value = this.presses.has(name); this.presses.delete(name); return value; }
    released(name: string): boolean { const value = this.releases.has(name); this.releases.delete(name); return value; }
    axis(negative: string, positive: string): number { return Number(this.held(positive)) - Number(this.held(negative)); }
    clear(): void {
        this.keys.clear(); this.sources.clear(); this.presses.clear(); this.releases.clear();
        for (const name of this.holds.keys()) this.holds.set(name, 0);
    }
}
export const PLAYER_ACTIONS: ActionBindings = Object.freeze({ left: ["KeyA", "ArrowLeft"], right: ["KeyD", "ArrowRight"],
    forward: ["KeyW", "ArrowUp"], back: ["KeyS", "ArrowDown"], up: ["KeyE"], down: ["KeyQ"],
    jump: ["Space", "ArrowUp"], run: ["ShiftLeft", "ShiftRight"], interact: ["KeyF"] });
