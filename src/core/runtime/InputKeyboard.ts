/** @module InputKeyboard @description Browser keyboard and focus handling shared by Play and both standalone players. */
import { InputActions } from "./InputActions";
import { eventCode } from "./InputSettings";

/** Always forward releases, even when focus moved into an editor field or a rebind started. */
export function handleGameKey(actions: InputActions, event: KeyboardEvent, down: boolean): boolean {
    if (down) {
        const target = event.target as HTMLElement | null;
        if (event.defaultPrevented || document.body.dataset.inputCapturing === "1" || event.isComposing
            || event.ctrlKey || event.altKey || event.metaKey || target?.isContentEditable
            || target?.closest?.("input,select,textarea,[contenteditable=true]")) return false;
    }
    const code = eventCode(event);
    if (!code || !actions.setKey(code, down, event.repeat)) return false;
    if (down) event.preventDefault();
    return true;
}

/** Some browsers hide a page without sending window blur or the final keyup. */
export function onInputFocusLoss(release: () => void): () => void {
    const visibility = () => { if (document.hidden) release(); };
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", visibility);
    return () => {
        window.removeEventListener("blur", release);
        document.removeEventListener("visibilitychange", visibility);
    };
}
