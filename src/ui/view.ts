import type { NameIssue } from "../core/naming";
import { MIN_AUTO_FIX_DELAY, Settings } from "../core/settings";

export interface PaneHandlers {
    onChange(change: Partial<Settings>): void;
    onFix(): void;
    onReset(): void;
}

/** A naming issue, with a way to rename it when MxLint may: resolves to an error message, or undefined when renamed. */
export interface NameRow {
    issue: NameIssue;
    rename?: (newName: string) => Promise<string | undefined>;
}

export interface PaneView {
    setStatus(text: string, kind?: "ok" | "info" | "error"): void;
    /** Shows the naming check's outcome: the issues, or a message when there is nothing to list. */
    showNames(heading: string, rows: NameRow[] | string): void;
    /** Shows that the names are being checked, with the previous outcome faded until the new one arrives. */
    setNamesBusy(busy: boolean): void;
}

const STYLE = `
:root {
    --bg: #ffffff; --surface: #f6f7f9; --fg: #1f2329; --muted: #646a73; --border: #dfe1e5;
    --accent: #146ff4; --accent-fg: #ffffff; --accent-hover: #0d5cd1; --ok: #1a7f37; --error: #c62828;
    --track: #c9cdd4; --focus: rgba(20, 111, 244, 0.35);
}
:root[data-theme="dark"] {
    --bg: #1e1f22; --surface: #26282c; --fg: #e3e5e8; --muted: #9aa0a8; --border: #3a3d42;
    --accent: #3d8bff; --accent-fg: #ffffff; --accent-hover: #5c9dff; --ok: #4cc26b; --error: #ff6b6b;
    --track: #4a4e55; --focus: rgba(61, 139, 255, 0.45);
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--fg); font: 12px/1.45 "Segoe UI", system-ui, sans-serif; }
.pane { padding: 14px 16px 16px; display: flex; flex-direction: column; gap: 14px; max-width: 440px; }
.header { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.title { font-size: 14px; font-weight: 600; }
.badge { font-size: 11px; color: var(--muted); display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.badge::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--track); }
.badge.on::before { background: var(--ok); }
.subtitle { color: var(--muted); margin-top: 2px; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 4px 12px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 9px 0; }
.row + .row { border-top: 1px solid var(--border); }
.label { font-weight: 500; }
.hint { color: var(--muted); font-size: 11px; margin-top: 1px; }
.field { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); }
input[type=number] {
    width: 58px; padding: 4px 6px; font: inherit; color: var(--fg); background: var(--bg);
    border: 1px solid var(--border); border-radius: 4px; text-align: right;
}
input[type=number]:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 2px var(--focus); }
.switch { position: relative; width: 34px; height: 18px; flex: none; }
.switch input { position: absolute; inset: 0; opacity: 0; margin: 0; cursor: pointer; }
.switch span { position: absolute; inset: 0; border-radius: 9px; background: var(--track); transition: background 0.15s; pointer-events: none; }
.switch span::after {
    content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%;
    background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3); transition: transform 0.15s;
}
.switch input:checked + span { background: var(--accent); }
.switch input:checked + span::after { transform: translateX(16px); }
.switch input:focus-visible + span { box-shadow: 0 0 0 2px var(--focus); }
.actions { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
button {
    font: inherit; font-weight: 600; padding: 6px 14px; border-radius: 4px; border: 1px solid var(--accent);
    background: var(--accent); color: var(--accent-fg); cursor: pointer;
}
button:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
button.secondary { background: transparent; color: var(--fg); border-color: var(--border); font-weight: 500; }
button.secondary:hover { background: var(--surface); border-color: var(--muted); }
button:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--focus); }
.status { color: var(--muted); min-height: 1em; }
.how { border-top: 1px solid var(--border); padding-top: 10px; }
.how summary { cursor: pointer; font-weight: 600; color: var(--accent); list-style-position: inside; }
.how summary:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--focus); border-radius: 3px; }
.rules { margin: 8px 0 0; padding-left: 18px; display: flex; flex-direction: column; gap: 7px; color: var(--fg); }
.rules strong { font-weight: 600; }
.tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border); }
button.tab {
    background: transparent; color: var(--muted); border: none; border-bottom: 2px solid transparent; border-radius: 0;
    padding: 6px 10px; margin-bottom: -1px;
}
button.tab:hover { background: transparent; color: var(--fg); }
button.tab[aria-selected="true"] { color: var(--fg); border-bottom-color: var(--accent); }
.panel { display: flex; flex-direction: column; gap: 14px; }
.panel[hidden] { display: none; }
.names { display: flex; flex-direction: column; gap: 8px; }
.names-title { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.busy { font-size: 11px; color: var(--muted); }
.busy::before {
    content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%;
    border: 1.5px solid var(--muted); border-top-color: transparent; animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.names-list { display: flex; flex-direction: column; gap: 8px; transition: opacity 0.15s; }
.names-list.stale { opacity: 0.45; }
.issue { background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 8px 12px; display: flex; flex-direction: column; gap: 4px; }
.issue-name { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.issue-name code { font: 12px Consolas, "Cascadia Mono", monospace; word-break: break-all; }
.tag { font-size: 11px; color: var(--muted); white-space: nowrap; }
.issue-fix { display: flex; gap: 6px; margin-top: 2px; }
input[type=text] {
    flex: 1; min-width: 0; padding: 4px 6px; font: 12px Consolas, "Cascadia Mono", monospace; color: var(--fg); background: var(--bg);
    border: 1px solid var(--border); border-radius: 4px;
}
input[type=text]:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 2px var(--focus); }
button.small { padding: 3px 10px; }
.status.ok { color: var(--ok); }
.status.error { color: var(--error); }
`;

type Tab = "formatting" | "names";
/** The open tab, kept when the pane is rendered again (after a reset). */
let activeTab: Tab = "formatting";

export function renderPane(root: HTMLElement, settings: Settings, handlers: PaneHandlers): PaneView {
    let current = { ...settings };
    const rules = el("ol", "rules");
    rules.append(...ruleItems(current));
    const change = (update: Partial<Settings>) => {
        current = { ...current, ...update };
        rules.replaceChildren(...ruleItems(current));
        handlers.onChange(update);
    };

    if (!document.getElementById("mxlint-style")) {
        const style = document.createElement("style");
        style.id = "mxlint-style";
        style.textContent = STYLE;
        document.head.append(style);
    }

    const badge = el("span", "badge");
    const setBadge = (on: boolean) => {
        badge.className = on ? "badge on" : "badge";
        badge.textContent = on ? "Auto-fix on" : "Auto-fix off";
    };
    setBadge(settings.autoFix);

    const autoFix = el("input") as HTMLInputElement;
    autoFix.type = "checkbox";
    autoFix.checked = settings.autoFix;
    autoFix.setAttribute("aria-label", "Fix automatically");
    autoFix.onchange = () => {
        setBadge(autoFix.checked);
        change({ autoFix: autoFix.checked });
    };
    const toggle = el("label", "switch");
    toggle.append(autoFix, el("span"));

    const arrowLength = numberInput(settings.arrowLength, 1, "Arrow length");
    arrowLength.onchange = () => {
        const value = Number(arrowLength.value);
        if (value > 0) change({ arrowLength: value });
        else arrowLength.value = String(settings.arrowLength);
    };
    const tolerance = numberInput(settings.tolerance, 0, "Tolerance");
    tolerance.onchange = () => {
        const value = Number(tolerance.value);
        if (value >= 0) change({ tolerance: value });
        else tolerance.value = String(settings.tolerance);
    };

    const delay = numberInput(settings.autoFixDelay, MIN_AUTO_FIX_DELAY, "Auto-fix delay");
    delay.step = "0.5";
    delay.onchange = () => {
        const value = Number(delay.value);
        if (!(value >= 0)) {
            delay.value = String(current.autoFixDelay);
            return;
        }
        const clamped = Math.max(MIN_AUTO_FIX_DELAY, value);
        delay.value = String(clamped);
        change({ autoFixDelay: clamped });
    };

    const labelGap = numberInput(settings.variableLabelGap, 0, "Variable name space");
    labelGap.onchange = () => {
        const value = Number(labelGap.value);
        if (value >= 0) change({ variableLabelGap: value });
        else labelGap.value = String(settings.variableLabelGap);
    };

    const decisionArrowLength = numberInput(settings.decisionArrowLength, 1, "Arrow length after a decision");
    decisionArrowLength.onchange = () => {
        const value = Number(decisionArrowLength.value);
        if (value > 0) change({ decisionArrowLength: value });
        else decisionArrowLength.value = String(settings.decisionArrowLength);
    };

    const fixHappy = el("input") as HTMLInputElement;
    fixHappy.type = "checkbox";
    fixHappy.checked = settings.fixHappyPath;
    fixHappy.setAttribute("aria-label", "Fix the happy path");
    fixHappy.onchange = () => change({ fixHappyPath: fixHappy.checked });
    const fixHappyToggle = el("label", "switch");
    fixHappyToggle.append(fixHappy, el("span"));

    const fixParameters = el("input") as HTMLInputElement;
    fixParameters.type = "checkbox";
    fixParameters.checked = settings.fixParameters;
    fixParameters.setAttribute("aria-label", "Fix the parameters");
    fixParameters.onchange = () => change({ fixParameters: fixParameters.checked });
    const fixParametersToggle = el("label", "switch");
    fixParametersToggle.append(fixParameters, el("span"));

    const shortBranch = numberInput(settings.shortBranchActions, 0, "Short branch");
    shortBranch.step = "1";
    shortBranch.onchange = () => {
        const value = Number(shortBranch.value);
        if (Number.isInteger(value) && value >= 0) change({ shortBranchActions: value });
        else shortBranch.value = String(current.shortBranchActions);
    };

    const centerLoop = el("input") as HTMLInputElement;
    centerLoop.type = "checkbox";
    centerLoop.checked = settings.centerLoopContent;
    centerLoop.setAttribute("aria-label", "Center loop content");
    centerLoop.onchange = () => change({ centerLoopContent: centerLoop.checked });

    const centerLoopToggle = el("label", "switch");
    centerLoopToggle.append(centerLoop, el("span"));

    const keepAnnotations = el("input") as HTMLInputElement;
    keepAnnotations.type = "checkbox";
    keepAnnotations.checked = settings.keepAnnotationsInLoops;
    keepAnnotations.setAttribute("aria-label", "Keep annotations inside loops");
    keepAnnotations.onchange = () => change({ keepAnnotationsInLoops: keepAnnotations.checked });
    const keepAnnotationsToggle = el("label", "switch");
    keepAnnotationsToggle.append(keepAnnotations, el("span"));

    const status = el("span", "status");
    const fix = el("button", undefined, "Fix current flow");
    fix.onclick = () => handlers.onFix();
    const reset = el("button", "secondary", "Reset to defaults");
    reset.onclick = () => handlers.onReset();

    const entityFirst = el("input") as HTMLInputElement;
    entityFirst.type = "checkbox";
    entityFirst.checked = settings.entityFirstVariables;
    entityFirst.setAttribute("aria-label", "Variables start with their entity");
    entityFirst.onchange = () => change({ entityFirstVariables: entityFirst.checked });
    const entityFirstToggle = el("label", "switch");
    entityFirstToggle.append(entityFirst, el("span"));

    const busy = el("span", "busy", "Checking…");
    busy.hidden = true;
    const namesHeading = el("div", "subtitle");
    const namesList = div("names-list");
    const names = div("names",
        div("", div("names-title", el("span", "title", "Names"), busy), namesHeading),
        div("card", row("Variables start with their entity", "Logging_New rather than NewLogging. Off: variables are only checked for numbering (Order2).", entityFirstToggle)),
        namesList
    );

    const formatting = div("panel",
        div("card",
            row("Fix automatically", "Fixes the open flow once you stop changing it.", toggle),
            row("Auto-fix delay", "Wait after your last change.", field(delay, "s")),
            row(
                "Fix the happy path",
                "On: a decision's true outcome continues to the right and its false outcome goes down. Off: both keep the direction and distance you drew from the decision; everything else is still tidied.",
                fixHappyToggle
            ),
            row("Fix the parameters", "On: the input parameters are stacked above the start event. Off: they stay where you put them.", fixParametersToggle),
            row("Arrow length", "Gap between connected objects.", field(arrowLength)),
            row("After a decision", "Arrows leaving a decision, which carry its outcome.", field(decisionArrowLength)),
            row("Short branch", "A false outcome, error handler or object type outcome with up to this many actions before its end event runs straight down.", field(shortBranch, "actions")),
            row("Variable name space", "Extra room below an activity's variable name.", field(labelGap)),
            row("Tolerance", "Allowed deviation when checking.", field(tolerance)),
            row("Tall loops", "The loop's first row runs through its middle, in line with the flow around it. Off: loops are as small as possible.", centerLoopToggle),
            row("Keep annotations inside loops", "A loop grows to fit the annotations in it.", keepAnnotationsToggle)
        ),
        div("actions", fix, reset, status),
        details("How it works", rules)
    );
    const naming = div("panel", names);

    const tabs = div("tabs");
    tabs.setAttribute("role", "tablist");
    const tabButtons = ([["formatting", "Formatting", formatting], ["names", "Names", naming]] as const).map(([tab, label, panel]) => {
        const button = el("button", "tab", label);
        button.setAttribute("role", "tab");
        panel.setAttribute("role", "tabpanel");
        button.onclick = () => select(tab);
        return { tab, button, panel };
    });
    const select = (tab: Tab) => {
        activeTab = tab;
        for (const t of tabButtons) {
            t.button.setAttribute("aria-selected", String(t.tab === tab));
            t.panel.hidden = t.tab !== tab;
        }
    };
    tabs.append(...tabButtons.map(t => t.button));
    select(activeTab);

    root.replaceChildren(
        div("pane",
            div("",
                div("header", el("span", "title", "MxLint"), badge),
                el("div", "subtitle", "Keeps microflow, nanoflow and rule layouts tidy, and names following the conventions.")
            ),
            tabs,
            formatting,
            naming
        )
    );

    return {
        setStatus(text, kind = "info") {
            status.className = `status ${kind}`;
            status.textContent = text;
        },
        showNames(heading, rows) {
            namesHeading.textContent = heading;
            namesList.replaceChildren(...(typeof rows === "string" ? (rows ? [el("div", "hint", rows)] : []) : rows.map(issueCard)));
        },
        setNamesBusy(isBusy) {
            busy.hidden = !isBusy;
            namesList.classList.toggle("stale", isBusy);
        }
    };
}

/** The rules the fixer applies, with the current settings filled in. */
function ruleItems(s: Settings): HTMLElement[] {
    const rules: [string, string][] = [
        ["Happy path", `Runs left to right: arrows leave the right side and enter the left side. They are ${s.arrowLength}px after an action and ${s.decisionArrowLength}px after a decision, which shows its outcome on the arrow.${s.fixHappyPath ? "" : " Decisions are the exception: their true and false outcomes keep the direction and distance you drew from the decision (fixing the happy path is off)."}`],
        ["Unhappy path", `Error handlers and false outcomes go straight down, further down when something is in the way, and up only when there is no room below at all. A branch you drew upward stays up. ${s.shortBranchActions > 0 ? `A false outcome or error handler with up to ${s.shortBranchActions} action${s.shortBranchActions === 1 ? "" : "s"} before its end event runs straight down as a whole, end event included. So does such a branch after an enumeration or object type outcome you drew straight below (or above) its decision; one drawn to the side continues to the side.` : ""}`],
        ["Your own layouts", "Enumeration and inheritance outcomes are yours to arrange: they keep their position relative to the decision, and their arrows are left alone."],
        ["Merges", "A merge goes where the lines into it are straightest and stay clear of other objects. A false outcome drops straight into its merge where possible, even if the decision moves right for it."],
        ["Labels", `Variable names under activities, and return values under end events, get ${s.variableLabelGap}px of room below them. A name wider than its activity makes the arrow beside it longer only where needed to keep it 8px from the next label.`],
        ["No lines through objects", "Curved arrows follow the planned route around objects. A branch that would run its line under a loop or other object moves down until it is clear."],
        ["Loops", `Loops are sized tightly around their contents${s.keepAnnotationsInLoops ? " and the annotations in them" : ""}. ${s.centerLoopContent ? "Tall loops place the iterator above the contents and align the first row with the loop's horizontal center." : "Compact loops place the contents beside or below the iterator, whichever makes the loop smaller."}`],
        ["Input parameters", s.fixParameters ? `Input parameters are stacked vertically above the start event, preserving their original order, with 47px between parameters and 65px between the lowest parameter and the start event. The stack moves further up when another flow object is in the way.` : "Input parameters stay where they are (fixing input parameters is off)."],
        ["What stays put", `The start event${s.fixParameters ? "" : ", parameters"} and free annotations stay where they are. An annotation attached to an object moves along with it.`],
        ["When it runs", s.autoFix ? `Automatically, ${s.autoFixDelay}s after your last change to the open flow, or when you press "Fix current flow". Undo (Ctrl+Z) reverts a fix.` : `When you press "Fix current flow" (auto-fix is off). Undo (Ctrl+Z) reverts a fix.`]
    ];
    return rules.map(([title, text]) => {
        const item = el("li");
        item.append(el("strong", undefined, `${title}:`), " ", text);
        return item;
    });
}

const TARGETS: Record<NameIssue["target"], string> = { document: "Document", variable: "Variable", parameter: "Parameter", value: "Value" };

function issueCard({ issue, rename }: NameRow): HTMLElement {
    const card = div("issue", div("issue-name", el("code", undefined, issue.name), el("span", "tag", TARGETS[issue.target])), el("div", "hint", issue.message));
    if (!rename && issue.target !== "document") return card;
    const input = el("input") as HTMLInputElement;
    input.type = "text";
    input.value = issue.suggestion ?? issue.name;
    input.setAttribute("aria-label", `New name for ${issue.name}`);
    const feedback = el("div", "status");
    if (rename) {
        const button = el("button", "small", "Rename");
        const apply = async () => {
            button.setAttribute("disabled", "");
            const error = await rename(input.value.trim());
            feedback.className = "status error";
            feedback.textContent = error ?? "";
            button.removeAttribute("disabled");
        };
        button.onclick = apply;
        input.onkeydown = event => void (event.key === "Enter" && apply());
        card.append(div("issue-fix", input, button), feedback);
        return card;
    }
    // Documents are renamed in Studio Pro, which updates everything that uses them.
    const copy = el("button", "small", "Copy");
    copy.onclick = async () => {
        feedback.className = "status ok";
        feedback.textContent = (await copyText(input)) ? "Copied. Select the document in the App Explorer, press F2 and paste." : "";
        if (!feedback.textContent) {
            feedback.className = "status error";
            feedback.textContent = "Could not copy; select the text and press Ctrl+C.";
        }
    };
    card.append(div("issue-fix", input, copy), feedback);
    return card;
}

async function copyText(input: HTMLInputElement): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(input.value);
        return true;
    } catch {
        input.select();
        return document.execCommand("copy");
    }
}

function details(summary: string, content: HTMLElement): HTMLElement {
    const element = el("details", "how");
    element.append(el("summary", undefined, summary), content);
    return element;
}

function row(label: string, hint: string, control: HTMLElement): HTMLElement {
    return div("row", div("", el("div", "label", label), el("div", "hint", hint)), control);
}

function field(input: HTMLInputElement, unit = "px"): HTMLElement {
    const wrapper = el("label", "field");
    wrapper.append(input, unit);
    return wrapper;
}

function numberInput(value: number, min: number, label: string): HTMLInputElement {
    const input = el("input") as HTMLInputElement;
    input.type = "number";
    input.min = String(min);
    input.value = String(value);
    input.setAttribute("aria-label", label);
    return input;
}

function div(className: string, ...children: (HTMLElement | string)[]): HTMLElement {
    const element = el("div", className || undefined);
    element.append(...children);
    return element;
}

function el(tag: string, className?: string, text?: string): HTMLElement {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
}
