export interface Settings {
    /** Required gap in pixels between the edges of two connected objects. */
    arrowLength: number;
    /** The same for arrows leaving a decision, which carry an outcome caption such as "true". */
    decisionArrowLength: number;
    /** Allowed deviation in pixels for arrow length and alignment. */
    tolerance: number;
    /** Fix the layout of the open flow automatically once it has not changed for `autoFixDelay` seconds. */
    autoFix: boolean;
    autoFixDelay: number;
    /** Extra space below activities that show a variable name, so arrows and objects below clear the text. */
    variableLabelGap: number;
    /** Tall loops: the iterator at the top and the first row of the loop on the loop's middle line. Off: compact loops. */
    centerLoopContent: boolean;
    /** Size loops around the annotations inside them too, so those stay within the loop's border. */
    keepAnnotationsInLoops: boolean;
    /** Lay out decisions' true and false outcomes; when off, they keep the layout the developer drew. */
    fixHappyPath: boolean;
    /**
     * A false outcome, error handler, or enumeration or object type outcome with at most this many actions before its
     * end event runs straight down as a whole (0: never).
     */
    shortBranchActions: number;
    /** Object and list variables start with their entity (Logging_New, not NewLogging). */
    entityFirstVariables: boolean;
}

/** Shortest auto-fix delay in seconds: 0 fixes as soon as Studio Pro reports a change. */
export const MIN_AUTO_FIX_DELAY = 0;

export const DEFAULT_SETTINGS: Settings = {
    arrowLength: 20,
    decisionArrowLength: 50,
    tolerance: 2,
    autoFix: true,
    autoFixDelay: 1.5,
    variableLabelGap: 30,
    centerLoopContent: false,
    keepAnnotationsInLoops: true,
    fixHappyPath: true,
    shortBranchActions: 3,
    entityFirstVariables: true
};

/** Arrow length for a flow leaving an object of the given type. */
export function arrowLengthFrom(origin: { $Type: string }, settings: Settings): number {
    const decision = origin.$Type === "Microflows$ExclusiveSplit" || origin.$Type === "Microflows$InheritanceSplit";
    return decision ? settings.decisionArrowLength : settings.arrowLength;
}

/** File in the app directory that stores the settings; each developer's own (the app's .gitignore lists it). */
export const SETTINGS_FILE = "mxlint.json";

export function parseSettings(text: string | null | undefined): Settings {
    if (!text) return { ...DEFAULT_SETTINGS };
    let raw: Partial<Settings>;
    try {
        raw = JSON.parse(text);
    } catch {
        return { ...DEFAULT_SETTINGS };
    }
    return {
        arrowLength: positiveNumber(raw.arrowLength, DEFAULT_SETTINGS.arrowLength),
        decisionArrowLength: positiveNumber(raw.decisionArrowLength, DEFAULT_SETTINGS.decisionArrowLength),
        tolerance: nonNegativeNumber(raw.tolerance, DEFAULT_SETTINGS.tolerance),
        autoFix: typeof raw.autoFix === "boolean" ? raw.autoFix : DEFAULT_SETTINGS.autoFix,
        autoFixDelay: Math.max(MIN_AUTO_FIX_DELAY, nonNegativeNumber(raw.autoFixDelay, DEFAULT_SETTINGS.autoFixDelay)),
        variableLabelGap: nonNegativeNumber(raw.variableLabelGap, DEFAULT_SETTINGS.variableLabelGap),
        centerLoopContent: typeof raw.centerLoopContent === "boolean" ? raw.centerLoopContent : DEFAULT_SETTINGS.centerLoopContent,
        keepAnnotationsInLoops: typeof raw.keepAnnotationsInLoops === "boolean" ? raw.keepAnnotationsInLoops : DEFAULT_SETTINGS.keepAnnotationsInLoops,
        fixHappyPath: typeof raw.fixHappyPath === "boolean" ? raw.fixHappyPath : DEFAULT_SETTINGS.fixHappyPath,
        shortBranchActions:
            typeof raw.shortBranchActions === "number" && Number.isInteger(raw.shortBranchActions) && raw.shortBranchActions >= 0
                ? raw.shortBranchActions
                : DEFAULT_SETTINGS.shortBranchActions,
        entityFirstVariables: typeof raw.entityFirstVariables === "boolean" ? raw.entityFirstVariables : DEFAULT_SETTINGS.entityFirstVariables
    };
}

function positiveNumber(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function nonNegativeNumber(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}
