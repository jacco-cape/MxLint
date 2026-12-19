import type { Microflows, StudioProApi } from "@mendix/extensions-api";
import { FlowDocument, useLabels, useTextMeasurer } from "./core/graph";
import { buildLabels } from "./labels";
import { fixLayout } from "./core/layout";
import { parseSettings, Settings, SETTINGS_FILE, splitSettings, USER_SETTINGS_FILE } from "./core/settings";

export const MICROFLOW = "Microflows$Microflow";
export const NANOFLOW = "Microflows$Nanoflow";
export const RULE = "Microflows$Rule";
export type FlowType = typeof MICROFLOW | typeof NANOFLOW | typeof RULE;
export const FLOW_TYPES: FlowType[] = [MICROFLOW, NANOFLOW, RULE];

export function isFlowType(type: string | null | undefined): type is FlowType {
    return type === MICROFLOW || type === NANOFLOW || type === RULE;
}

function modelApi(studioPro: StudioProApi, type: FlowType) {
    return type === NANOFLOW ? studioPro.app.model.nanoflows : type === RULE ? studioPro.app.model.rules : studioPro.app.model.microflows;
}

export async function loadFlow(studioPro: StudioProApi, id: string, type: FlowType): Promise<FlowDocument | null> {
    if (type === NANOFLOW) return studioPro.app.model.nanoflows.load<Microflows.Nanoflow>(NANOFLOW, id);
    if (type === RULE) return studioPro.app.model.rules.load<Microflows.Rule>(RULE, id);
    return studioPro.app.model.microflows.load<Microflows.Microflow>(MICROFLOW, id);
}

async function readFile(studioPro: StudioProApi, path: string): Promise<string | null> {
    try {
        return await studioPro.app.files.getFile(path);
    } catch {
        return null;
    }
}

export async function loadSettings(studioPro: StudioProApi): Promise<Settings> {
    const [project, user] = await Promise.all([readFile(studioPro, SETTINGS_FILE), readFile(studioPro, USER_SETTINGS_FILE)]);
    return parseSettings(project, user);
}

export async function saveSettings(studioPro: StudioProApi, settings: Settings): Promise<void> {
    const { project, user } = splitSettings(settings);
    const text = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
    await Promise.all([
        studioPro.app.files.putFile(SETTINGS_FILE, text(project)),
        studioPro.app.files.putFile(USER_SETTINGS_FILE, text(user))
    ]);
}

/** Font of the variable label under an activity, as Studio Pro's microflow editor draws it (`--default-font-size`). */
const LABEL_FONT = "11px 'Segoe UI'";
let labelsMeasured = false;

/** Measures variable names with a canvas in the extension's web view, instead of the rough estimate. */
function measureLabelsWithCanvas() {
    if (labelsMeasured) return;
    labelsMeasured = true;
    try {
        const context = new OffscreenCanvas(1, 1).getContext("2d");
        if (!context) return;
        context.font = LABEL_FONT;
        useTextMeasurer(text => context.measureText(text).width);
    } catch (error) {
        console.error("MxLint: cannot measure text, using an estimate.", error);
    }
}

export type FixResult = "fixed" | "unchanged" | "failed";

/**
 * Fixes the layout of a flow and saves it, only when something actually changed. Failures are logged, and shown
 * as well unless `silent` (auto-fix).
 */
export async function fixFlow(studioPro: StudioProApi, id: string, type: FlowType, silent = false, known?: Settings): Promise<FixResult> {
    return (await fixFlowWithGeometry(studioPro, id, type, silent, known)).result;
}

/** fixFlow, also telling what the flow looked like before and after (see `geometry`), for auto-fix to compare. */
export async function fixFlowWithGeometry(
    studioPro: StudioProApi,
    id: string,
    type: FlowType,
    silent = false,
    known?: Settings
): Promise<{ result: FixResult; before?: string; after?: string }> {
    const [doc, settings] = await Promise.all([loadFlow(studioPro, id, type), known ?? loadSettings(studioPro)]);
    if (!doc) return { result: "failed" };
    measureLabelsWithCanvas();
    try {
        const labels = await buildLabels(studioPro, doc);
        useLabels(obj => labels.get(obj.$ID));
        const before = geometry(doc);
        fixLayout(doc, settings);
        const after = geometry(doc);
        if (after === before) return { result: "unchanged", before, after };
        await modelApi(studioPro, type).save(doc);
        return { result: "fixed", before, after };
    } catch (error) {
        console.error(`MxLint could not fix the layout of ${doc.name}.`, error);
        if (!silent) await studioPro.ui.messageBoxes.show("error", `MxLint could not fix the layout of ${doc.name}.`, String(error));
        return { result: "failed" };
    }
}

/** Everything the fixer may change, so a fix that changes nothing is not saved (and does not trigger another fix). */
function geometry(doc: FlowDocument): string {
    const objects: unknown[] = [];
    const collect = (list: Microflows.MicroflowObject[]) => {
        for (const o of list) {
            objects.push([o.$ID, o.relativeMiddlePoint, o.size]);
            if (o.$Type === "Microflows$LoopedActivity") collect(o.objectCollection.objects);
        }
    };
    collect(doc.objectCollection.objects);
    const flows = doc.flows.map(f => {
        const line = f.line.$Type === "Microflows$BezierCurve" ? [f.line.originControlVector, f.line.destinationControlVector] : [...f.line.segmentPositions];
        return [f.$ID, f.originConnectionIndex, f.destinationConnectionIndex, line];
    });
    return JSON.stringify([objects, flows]);
}

/** Fixes the flow that is open in the editor, if any. */
export async function fixActiveFlow(studioPro: StudioProApi): Promise<FixResult | "no-flow"> {
    const active = await studioPro.ui.editors.getActiveDocument();
    if (!active || !isFlowType(active.documentType)) return "no-flow";
    return fixFlow(studioPro, active.documentId, active.documentType);
}
