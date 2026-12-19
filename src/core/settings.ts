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
    /** Stack a flow's input parameters straight above its start event; when off, they stay where the developer put them. */
    fixParameters: boolean;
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
    arrowLength: 14,
    decisionArrowLength: 40,
    tolerance: 2,
    autoFix: true,
    autoFixDelay: 1.5,
    variableLabelGap: 30,
    centerLoopContent: false,
    keepAnnotationsInLoops: true,
    fixHappyPath: true,
    fixParameters: false,
    shortBranchActions: 3,
    entityFirstVariables: true
};

/** Arrow length for a flow leaving an object of the given type. */
export function arrowLengthFrom(origin: { $Type: string }, settings: Settings): number {
    const decision = origin.$Type === "Microflows$ExclusiveSplit" || origin.$Type === "Microflows$InheritanceSplit";
    return decision ? settings.decisionArrowLength : settings.arrowLength;
}

/** File in the app directory with the settings of the whole project; commit it so everyone formats the same way. */
export const SETTINGS_FILE = "mxlint.json";
/** File with the settings that belong to one person; the app's .gitignore lists it. */
export const USER_SETTINGS_FILE = "mxlint.user.json";
/** Settings that each person chooses for themselves, instead of the project. */
const USER_KEYS: (keyof Settings)[] = ["autoFix", "autoFixDelay"];

function parseJson(text: string | null | undefined): Record<string, unknown> {
    if (!text) return {};
    try {
        const value: unknown = JSON.parse(text);
        return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    } catch {
        return {};
    }
}

export function parseSettings(projectText: string | null | undefined, userText?: string | null): Settings {
    const project = parseJson(projectText);
    const user = parseJson(userText);
    // Personal settings come only from the personal file, so a value someone committed in the project file by mistake
    // (or from before this split) does not decide for everybody.
    const raw: Record<string, unknown> = { ...project };
    for (const key of USER_KEYS) raw[key] = user[key];
    return parseRaw(raw);
}

/** Splits settings into what is saved for the project and what is saved for this person. */
export function splitSettings(settings: Settings): { project: Record<string, unknown>; user: Record<string, unknown> } {
    const project: Record<string, unknown> = {};
    const user: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(settings)) {
        (USER_KEYS.includes(key as keyof Settings) ? user : project)[key] = value;
    }
    return { project, user };
}

function parseRaw(raw: Record<string, unknown>): Settings {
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
        fixParameters: typeof raw.fixParameters === "boolean" ? raw.fixParameters : DEFAULT_SETTINGS.fixParameters,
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
