/** @module InputSettingsHost @description Editor host that persists named-input bindings and notifies Play. */
import React, { useEffect, useRef } from "react";
import type { InputDevices } from "../core/runtime/InputDevices";
import { ActionBindings } from "../core/runtime/InputActions";
import { browserInputStorage, readInputSettings, writeInputSettings } from "../core/runtime/InputSettings";
import { mountInputSettings } from "../core/runtime/InputSettingsView";

export function InputSettingsHost({ onChange, onCaptureStart, devices, onClose }: {
    devices?: InputDevices;
    onClose?: () => void;
    onChange: (bindings: ActionBindings) => void;
    onCaptureStart?: () => void;
}) {
    const host = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const node = host.current;
        if (!node) return undefined;
        const view = mountInputSettings(node, {
            bindings: readInputSettings(browserInputStorage()),
            devices, onClose, onCaptureStart,
            onChange(next) {
                const storage = browserInputStorage();
                if (!storage) throw new Error("This browser cannot store control settings.");
                writeInputSettings(storage, next);
                onChange(next);
            }
        });
        return () => view.dispose();
    }, [onChange, onCaptureStart, devices, onClose]);
    return <div ref={host} />;
}
