/**
 * @module ConflictPanel.test
 * @description Verify explicit decisions across pages and keep destructive choices out of bulk actions.
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { ConflictPanel } from "./ConflictPanel";
import type { ConflictRow } from "../core/actions/ConflictReview";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("bulk decisions cover all pages but never authorize deleting local edits or replacing a shared dependency", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const rows: ConflictRow[] = Array.from({ length: 7 }, (_, i) => ({
        title: "Field " + i, key: String(i), detail: "Styles", field: i < 5,
        options: [{ value: "local", label: "Keep" }, { value: "incoming", label: "Accept" }]
    }));
    rows[6].options = [{ value: "detach", label: "Detach" }, { value: "remove", label: "Remove" }];
    const onApply = jest.fn(), onCancel = jest.fn();
    const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === label)!;
    const choose = (id: string, value: string) => {
        const field = host.querySelector<HTMLSelectElement>(`select[aria-label="Decision ${id}"]`)!;
        act(() => { field.value = value; field.dispatchEvent(new Event("change", { bubbles: true })); });
    };
    try {
        act(() => root.render(<ConflictPanel rows={rows} title="Review" onApply={onApply} onCancel={onCancel} />));
        act(() => button("Use all incoming").click());
        expect(button("Apply decisions").disabled).toBe(true);
        act(() => button("First undecided").click());
        choose("7", "detach");
        expect(button("Apply decisions").disabled).toBe(true);
        choose("6", "local");
        act(() => button("Apply decisions").click());
        expect(onApply).toHaveBeenCalledWith({ 0:"incoming", 1:"incoming", 2:"incoming", 3:"incoming",
            4:"incoming", 5:"local", 6:"detach" });
        act(() => button("Cancel review").click());
        expect(onCancel).toHaveBeenCalledTimes(1);
    } finally { act(() => root.unmount()); }
});
