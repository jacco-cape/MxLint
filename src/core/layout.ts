import type { Microflows, Primitives } from "@mendix/extensions-api";
import {
    ACTIVITY_HEIGHT, approximateRoute, attachPoint, BOTTOM, buildGraph, LABEL_MARGIN, rowGap, SIDE_MARGIN, classify, drawnRect, FlowDocument, Graph, isBranchEnd, iteratorZone, runsSideways, shortBranchStart, isCustomCase, isFlowObject, isUnhappy, labelHeight, labelOverflow, labelRect, LEFT, MfObject, Point, rectAt, Rect,
    RIGHT, ROOT, routeBetween, routeCrosses, SequenceFlow, SIDE_DIRECTIONS, spacingRect, TOP
} from "./graph";
import { captionWidth } from "./captions";
import { arrowLengthFrom, Settings } from "./settings";

export interface LayoutResult {
    movedObjects: number;
    warnings: string[];
}

/** How many extra rows (of one arrow length) below its preferred position a branch may be pushed before it goes up. */
const MAX_EXTRA_ROWS = 12;
/** Bezier control vector lengths Studio Pro itself uses. */
const ACTIVITY_CONTROL_LENGTH = 30;
const OTHER_CONTROL_LENGTH = 15;
/**
 * Merge placement costs, in pixels of line: a bend, a line through an object, going above the main input's row
 * (unhappy paths go down unless they cannot), leaving the row of a happy main input (the flow continues on its row,
 * even if a line into the merge then has to pass close to something), and each pixel away from the main input's row.
 */
const BEND_COST = 100;
const CROSSING_COST = 1000;
const ABOVE_COST = 500;
const LEAVE_ROW_COST = 1500;
const ROW_DRIFT_COST = 2;
const MERGE = "Microflows$ExclusiveMerge";
/** Placement attempts per canvas (or loop) before the layout stops searching; plenty for any real flow. */
const MAX_ATTEMPTS = 20000;
/** How far a decision may move right to make room for its branch next to the branch before it. */
const MAX_BRANCH_SHIFT = 300;
/** Space between a loop's border and its contents. */
const LOOP_PADDING = 20;
/** Space between stacked input parameters. */
const PARAMETER_GAP = 47;
/** Space between the lowest parameter and the start event. */
const PARAMETER_START_GAP = 65;
/** Space between a loop's border and its contents for tall loops. */
const LOOP_PADDING_COMPACT = 10;
/** Extra space between the iterator's label and the contents below it, so Studio Pro's hover badges stay clear of the text. */
const ITERATOR_GAP = 15;

interface MergeInput {
    flow: SequenceFlow;
    origin: Point;
    happy: boolean;
    /** The origin's level, plus one for an unhappy or custom flow. */
    level: number;
}

type Size = Primitives.Size;

/**
 * Lays out a microflow, nanoflow or rule in place:
 * the happy path runs left to right, error handlers and `false` outcomes go down (or up when down is taken),
 * and every arrow gets the configured length where possible.
 */
export function fixLayout(doc: FlowDocument, settings: Settings): LayoutResult {
    const graph = buildGraph(doc, settings.shortBranchActions);
    // Activities first get their default height back, and the width at which their caption breaks at underscores, so
    // the layout works with those.
    const resized = new Set<string>();
    for (const { obj } of graph.nodes.values()) {
        if (obj.$Type === "Microflows$ActionActivity" && obj.size.height !== ACTIVITY_HEIGHT) {
            obj.size = { ...obj.size, height: ACTIVITY_HEIGHT };
            resized.add(obj.$ID);
        }
        const width = captionWidth(obj);
        if (width !== undefined && width !== obj.size.width) {
            obj.size = { ...obj.size, width };
            resized.add(obj.$ID);
        }
    }
    const originalSizes = new Map(graph.loops.map(loop => [loop.$ID, { ...loop.size }]));
    const warnings: string[] = [];
    const positions = new Map<string, Point>();

    // Inner loops first, so a loop's final size is known when its parent container is laid out.
    for (const loop of graph.loops) {
        layoutContainer(doc, graph, loop.$ID, settings, positions, warnings, loop);
    }
    layoutContainer(doc, graph, ROOT, settings, positions, warnings);
    // After the canvas, which sets where the start event ends up, and before the annotations, which follow their object.
    if (settings.fixParameters) placeParameters(graph, positions);

    moveAttachedAnnotations(doc, graph, positions, originalSizes);

    const moved = new Set<string>(resized);
    for (const [id, position] of positions) {
        const obj = graph.nodes.get(id)!.obj;
        if (obj.relativeMiddlePoint.x !== position.x || obj.relativeMiddlePoint.y !== position.y) {
            obj.relativeMiddlePoint = position;
            moved.add(id);
        }
    }
    updateFlows(graph, settings, moved);
    // Once more: a U-turn picks its side by the other lines, which may only have got their new shape after it.
    updateFlows(graph, settings, moved);
    return { movedObjects: moved.size, warnings };
}

/**
 * Stacks the input parameters straight above the start event, centered on it and in the order (top to bottom) they
 * were in. The stack goes further up when an object of the flow stands in its way.
 */
function placeParameters(graph: Graph, positions: Map<string, Point>) {
    const onCanvas = [...graph.nodes.values()].filter(n => n.container === ROOT).map(n => n.obj);
    const start = onCanvas.find(o => o.$Type === "Microflows$StartEvent");
    const parameters = onCanvas
        .filter(o => o.$Type === "Microflows$MicroflowParameterObject")
        .sort((a, b) => a.relativeMiddlePoint.y - b.relativeMiddlePoint.y || a.relativeMiddlePoint.x - b.relativeMiddlePoint.x);
    if (!start || parameters.length === 0) return;

    const center = positions.get(start.$ID) ?? start.relativeMiddlePoint;
    const obstacles = onCanvas
        .filter(o => o !== start && isFlowObject(o))
        .map(o => drawnRect(o, positions.get(o.$ID) ?? o.relativeMiddlePoint));
    const width = Math.max(...parameters.map(p => p.size.width));
    const height = parameters.reduce((sum, p) => sum + p.size.height, 0) + PARAMETER_GAP * (parameters.length - 1);

    let bottom = rectAt(start, center).top - PARAMETER_START_GAP;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const stack = { left: center.x - width / 2, right: center.x + width / 2, top: bottom - height, bottom };
        const blocker = obstacles.find(r => r.left < stack.right && stack.left < r.right && r.top < stack.bottom && stack.top < r.bottom);
        if (!blocker) break;
        bottom = blocker.top - PARAMETER_GAP;
    }

    // From the bottom up, so the one that was lowest ends up next to the start event.
    for (const parameter of [...parameters].reverse()) {
        positions.set(parameter.$ID, { x: Math.round(center.x), y: Math.round(bottom - parameter.size.height / 2) });
        bottom -= parameter.size.height + PARAMETER_GAP;
    }
}

/**
 * An annotation connected to an object moves along with it, keeping its offset on screen (also when the object is inside
 * a loop and the annotation is not, as positions inside a loop are relative to the loop). Free annotations stay put.
 */
function moveAttachedAnnotations(
    doc: FlowDocument,
    graph: Graph,
    positions: Map<string, Point>,
    /** Loop sizes before layout, as loops are resized in place. */
    originalSizes: Map<string, Size>
) {
    // Absolute position of an object, before (current model) or after (new positions, loop sizes already updated).
    const absolute = (id: string, after: boolean): Point => {
        const node = graph.nodes.get(id)!;
        const own = (after && positions.get(id)) || node.obj.relativeMiddlePoint;
        if (node.container === ROOT) return own;
        const loop = graph.nodes.get(node.container)!.obj;
        const loopCenter = absolute(loop.$ID, after);
        const size = after ? loop.size : (originalSizes.get(loop.$ID) ?? loop.size);
        return { x: loopCenter.x - size.width / 2 + own.x, y: loopCenter.y - size.height / 2 + own.y };
    };
    for (const flow of doc.flows) {
        if (flow.$Type !== "Microflows$AnnotationFlow") continue;
        for (const [annotationId, objectId] of [[flow.origin, flow.destination], [flow.destination, flow.origin]]) {
            const annotation = graph.nodes.get(annotationId)?.obj;
            if (annotation?.$Type !== "Microflows$Annotation" || !graph.nodes.has(objectId) || positions.has(annotationId)) continue;
            const before = absolute(objectId, false);
            const after = absolute(objectId, true);
            positions.set(annotationId, {
                x: annotation.relativeMiddlePoint.x + after.x - before.x,
                y: annotation.relativeMiddlePoint.y + after.y - before.y
            });
        }
    }
}


/** Annotations inside a container, with the object in that container they are attached to (if any). */
function annotationsIn(doc: FlowDocument, graph: Graph, containerId: string) {
    return [...graph.nodes.values()]
        .filter(n => n.container === containerId && n.obj.$Type === "Microflows$Annotation")
        .map(({ obj: annotation }) => {
            const flow = doc.flows.find(f => f.$Type === "Microflows$AnnotationFlow" && (f.origin === annotation.$ID || f.destination === annotation.$ID));
            const otherId = flow ? (flow.origin === annotation.$ID ? flow.destination : flow.origin) : undefined;
            const other = otherId ? graph.nodes.get(otherId) : undefined;
            return { annotation, attachedTo: other?.container === containerId ? other.obj : undefined };
        });
}

function layoutContainer(
    doc: FlowDocument,
    graph: Graph,
    containerId: string,
    settings: Settings,
    positions: Map<string, Point>,
    warnings: string[],
    loop?: Microflows.LoopedActivity
) {
    const objects = [...graph.nodes.values()]
        .filter(n => n.container === containerId && isFlowObject(n.obj))
        .map(n => n.obj);
    if (objects.length === 0) return;

    const ids = new Set(objects.map(o => o.$ID));
    const starts = objects
        .filter(o =>
            containerId === ROOT
                ? o.$Type === "Microflows$StartEvent"
                : !(graph.incoming.get(o.$ID) ?? []).some(f => ids.has(f.origin))
        )
        .sort((a, b) => a.relativeMiddlePoint.y - b.relativeMiddlePoint.y || a.relativeMiddlePoint.x - b.relativeMiddlePoint.x);

    const placer = new Placer(graph, ids, settings);
    placer.layoutAll(starts);

    const unreached = objects.filter(o => !placer.placed.has(o.$ID));
    for (const obj of unreached) placer.placed.set(obj.$ID, obj.relativeMiddlePoint);
    if (unreached.length > 0) {
        warnings.push(`${unreached.length} object(s) are not reachable from a start point and were not moved.`);
    }
    if (placer.forcedPlacements > 0) {
        warnings.push(`${placer.forcedPlacements} branch(es) could not be placed without overlapping other objects.`);
    }

if (loop) fitLoop(loop, objects, placer.placed, annotationsIn(doc, graph, containerId), settings.keepAnnotationsInLoops, settings.centerLoopContent, starts[0]?.$ID);
    for (const [id, p] of placer.placed) positions.set(id, { x: Math.round(p.x), y: Math.round(p.y) });
}

/**
 * Sizes a loop tightly around its contents: LOOP_PADDING on every side, with the contents either beside or below the
 * iterator icon and its label at the top-left, whichever makes the smaller loop. Positions inside a loop are relative to
 * its top-left corner. Annotations inside the loop keep their offset to the object they are attached to, or else to the
 * contents; with `keepAnnotations` the loop is sized around them too, so they stay inside its border.
 */
function fitLoop(
    loop: Microflows.LoopedActivity,
    objects: Microflows.MicroflowObject[],
    placed: Map<string, Point>,
    annotations: { annotation: Microflows.MicroflowObject; attachedTo?: Microflows.MicroflowObject }[],
    keepAnnotations: boolean,
    centered: boolean,
    anchorId?: string
) {
    for (const { annotation, attachedTo } of annotations) {
        const delta = attachedTo
            ? { x: placed.get(attachedTo.$ID)!.x - attachedTo.relativeMiddlePoint.x, y: placed.get(attachedTo.$ID)!.y - attachedTo.relativeMiddlePoint.y }
            : { x: 0, y: 0 };
        placed.set(annotation.$ID, { x: annotation.relativeMiddlePoint.x + delta.x, y: annotation.relativeMiddlePoint.y + delta.y });
    }

    const inside = keepAnnotations ? [...objects, ...annotations.map(a => a.annotation)] : objects;
    const content = boundingBox(inside.map(o => drawnRect(o, placed.get(o.$ID)!)));
    const width = content.right - content.left;
    const height = content.bottom - content.top;
    const zone = iteratorZone(loop);

    let left: number;
    let top: number;
    let size: { width: number; height: number };

    if (centered) {
        // Tall: iterator on top, first row on the middle line.
        const rowY = anchorId !== undefined ? placed.get(anchorId)!.y : (content.top + content.bottom) / 2;
        const minHalf = Math.max(
            rowY - content.top + zone.bottom + LABEL_MARGIN + ITERATOR_GAP,
            content.bottom - rowY + LOOP_PADDING_COMPACT
        );
        const half = Math.ceil(minHalf / 5) * 5;

        left = LOOP_PADDING_COMPACT;
        top = content.top + (half - rowY);
        size = {
            width: Math.round(Math.max(left + width + LOOP_PADDING_COMPACT, zone.right + LOOP_PADDING_COMPACT)),
            height: half * 2
        };
    } else {
        // Compact: contents beside or below the iterator, whichever is smaller.
        const beside = { left: zone.right + LABEL_MARGIN, top: LOOP_PADDING };
        const below = { left: LOOP_PADDING, top: zone.bottom + LABEL_MARGIN };
        const area = (c: { left: number; top: number }) => (c.left + width + LOOP_PADDING) * (c.top + height + LOOP_PADDING);
        const corner = area(beside) <= area(below) ? beside : below;
        left = corner.left;
        top = corner.top;
        size = { width: Math.round(corner.left + width + LOOP_PADDING), height: Math.round(corner.top + height + LOOP_PADDING) };
    }

    const shiftX = left - content.left;
    const shiftY = top - content.top;
    for (const [id, p] of placed) placed.set(id, { x: p.x + shiftX, y: p.y + shiftY });
    if (size.width !== loop.size.width || size.height !== loop.size.height) loop.size = size;
}

/**
 * How far a U-shaped line (leaving and entering on the same side, e.g. bottom to bottom) must run past its ends to pass
 * everything between them, such as an error branch hanging below the row, with an arrow length to spare.
 */
function uTurnDepth(a: Point, b: Point, side: number, obstacles: Rect[], arrowLength: number): number {
    const out = SIDE_DIRECTIONS[side];
    const [low, high] = out.y !== 0 ? [Math.min(a.x, b.x), Math.max(a.x, b.x)] : [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    const edge = out.y > 0 ? Math.max(a.y, b.y) : out.y < 0 ? Math.min(a.y, b.y) : out.x > 0 ? Math.max(a.x, b.x) : Math.min(a.x, b.x);
    let depth = arrowLength;
    for (const r of obstacles) {
        const [from, to] = out.y !== 0 ? [r.left, r.right] : [r.top, r.bottom];
        if (to <= low || from >= high) continue;
        // How far beyond the line's starting edge this object reaches, in the direction the U goes; also for an object
        // standing across that edge, such as a loop on the row that is taller than the objects the line connects.
        const reach = out.y > 0 ? r.bottom - edge : out.y < 0 ? edge - r.top : out.x > 0 ? r.right - edge : edge - r.left;
        if (reach > 0) depth = Math.max(depth, reach + arrowLength);
    }
    return depth;
}

/**
 * Control points for a U-turn curve that clears every obstacle by half an arrow length: starting below the deepest
 * object between the ends, it dips further until the curve itself (whose sides slant) is clear, within a limit.
 */
function uTurnCurve(a: Point, b: Point, side: number, obstacles: Rect[], arrowLength: number): { p1: Point; p2: Point; clear: boolean; depth: number } {
    const margin = arrowLength / 2;
    const inflated = obstacles.map(r => ({ left: r.left - margin, right: r.right + margin, top: r.top - margin, bottom: r.bottom + margin }));
    const first = uTurnDepth(a, b, side, obstacles, arrowLength);
    // A cubic only gets three quarters of the way to control points beside it, so they sit further out.
    const controlsAt = (depth: number) => {
        const corners = routeBetween(a, side, b, side, (depth * 4) / 3);
        return { p1: corners[1], p2: corners[corners.length - 2] };
    };
    const clear = (depth: number) => !inflated.some(r => routeCrosses(cubicPoints(a, controlsAt(depth).p1, controlsAt(depth).p2, b), r));
    // First between the ends and what lies beyond them (e.g. between two rows), where that is clear.
    for (let depth = arrowLength; depth < first; depth += arrowLength / 2) {
        if (clear(depth)) return { ...controlsAt(depth), clear: true, depth };
    }
    // Then past everything in between, deep enough for a curve under a tall loop: up to 16 steps of one arrow length.
    for (let attempt = 0, depth = first; attempt < 16; attempt++, depth += arrowLength) {
        if (clear(depth)) return { ...controlsAt(depth), clear: true, depth };
    }
    // Nothing clears it (something sits right where the line has to go): keep a sensible depth.
    return { ...controlsAt(first), clear: false, depth: first };
}

/**
 * A U-turn between two objects on the side it was planned on, or around the opposite side (e.g. over the top instead of
 * underneath) when that side is clear and the planned one is blocked, crosses more of the other `lines`, or would have
 * to go much further out (under a stack of branch rows rather than one row).
 */
function bestUTurn(from: MfObject, fromAt: Point, to: MfObject, toAt: Point, side: number, obstacles: Rect[], arrowLength: number, lines: Point[][] = []) {
    const attempt = (s: number) => {
        const a = attachPoint(from, s, fromAt);
        const b = attachPoint(to, s, toAt);
        return { side: s, a, b, ...uTurnCurve(a, b, s, obstacles, arrowLength) };
    };
    const planned = attempt(side);
    const other = attempt((side + 2) % 4);
    // Underneath may go about one branch row (an activity with its arrows) deeper than over the top.
    const extra = ACTIVITY_HEIGHT + 3 * arrowLength;
    if (planned.clear && other.clear) {
        const crossings = (u: typeof planned) => {
            const curve = cubicPoints(u.a, u.p1, u.p2, u.b);
            // A line running right along the curve counts too: lines keep an arrow length apart, as from objects.
            return lines.filter(line => polylinesCross(curve, line) || polylinesNear(curve, line, arrowLength)).length;
        };
        const [mine, theirs] = [crossings(planned), crossings(other)];
        if (mine !== theirs) return mine < theirs ? planned : other;
    }
    if (planned.clear && (!other.clear || planned.depth <= other.depth + extra)) return planned;
    return other.clear ? other : planned;
}

/** Whether two lines (as points along them) cross each other. */
function polylinesCross(p: Point[], q: Point[]): boolean {
    const turn = (a: Point, b: Point, c: Point) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    for (let i = 1; i < p.length; i++) {
        for (let j = 1; j < q.length; j++) {
            const [a, b, c, d] = [p[i - 1], p[i], q[j - 1], q[j]];
            if (turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0) return true;
        }
    }
    return false;
}

/** Whether a point of `p` comes closer than `distance` to the line `q`. */
function polylinesNear(p: Point[], q: Point[], distance: number): boolean {
    return p.some(a => q.some((c, j) => j > 0 && pointToSegment(a, q[j - 1], c) < distance));
}

function pointToSegment(p: Point, a: Point, b: Point): number {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = dx === 0 && dy === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Control points for one curve along a planned route: at the turns of an S, and for an L a little past its corner along
 * both legs, so the curve hugs the corner instead of cutting it wide (with both on the corner, a long line starts to
 * turn far before it). How far past: 1.1 x leg^0.6, fitted so the curve cuts the corner as little as it can while it
 * never runs visibly past it (at most 1px beyond the merge it goes into, or below its row).
 */
function curveControls(route: Point[]): [Point, Point] {
    if (route.length !== 3) return [route[1], route[route.length - 2]];
    const [a, corner, b] = route;
    const first = Math.hypot(corner.x - a.x, corner.y - a.y);
    const second = Math.hypot(b.x - corner.x, b.y - corner.y);
    if (first === 0 || second === 0) return [corner, corner];
    const past = (leg: number) => Math.min(leg, 1.1 * leg ** 0.6);
    const e = past(first) / first;
    const g = past(second) / second;
    return [
        { x: corner.x + (corner.x - a.x) * e, y: corner.y + (corner.y - a.y) * e },
        { x: corner.x - (b.x - corner.x) * g, y: corner.y - (b.y - corner.y) * g }
    ];
}

/** Points along a cubic curve from `a` to `b` with control points `p1` and `p2`. */
function cubicPoints(a: Point, p1: Point, p2: Point, b: Point, steps = 24): Point[] {
    const points: Point[] = [];
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const u = 1 - t;
        points.push({
            x: u * u * u * a.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * b.x,
            y: u * u * u * a.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * b.y
        });
    }
    return points;
}

/** With fixing the happy path switched off, a decision's true and false outcomes keep the layout the developer drew. */
/**
 * With fixing the happy path off, the flows inside a short branch after a decision outcome keep their drawn direction,
 * like the outcome itself; a branch after an error handler is still tidied.
 */
function keepsBranchDirection(flow: SequenceFlow, graph: Graph, settings: Settings): boolean {
    if (settings.fixHappyPath) return false;
    const start = shortBranchStart(flow, graph);
    return !!start && !start.isErrorHandler;
}

function keepsDecisionOutcome(flow: SequenceFlow, settings: Settings): boolean {
    const caseValue = flow.caseValues[0];
    return !settings.fixHappyPath && caseValue?.$Type === "Microflows$EnumerationCase" && (caseValue.value === "true" || caseValue.value === "false");
}

/**
 * Whether a variable name label comes too close to an object or another label: within a small margin above or below
 * it, within a few pixels beside it.
 */
function tooClose(label: Rect, other: Rect): boolean {
    const sideBySide = label.top < other.bottom && other.top < label.bottom;
    return distance(label, other) < (sideBySide ? SIDE_MARGIN : LABEL_MARGIN);
}

function middle(r: Rect): number {
    return (r.left + r.right) / 2;
}

/** Shortest distance between two rectangles (0 when they touch or overlap). */
function distance(a: Rect, b: Rect): number {
    const gapX = Math.max(b.left - a.right, a.left - b.right);
    const gapY = Math.max(b.top - a.bottom, a.top - b.bottom);
    return Math.hypot(Math.max(0, gapX), Math.max(0, gapY));
}

function boundingBox(rects: Rect[]): Rect {
    return {
        left: Math.min(...rects.map(r => r.left)),
        right: Math.max(...rects.map(r => r.right)),
        top: Math.min(...rects.map(r => r.top)),
        bottom: Math.max(...rects.map(r => r.bottom))
    };
}

/** Objects that will move right by `dx` (see Placer.movingWith). */
interface Moved {
    ids: Set<string>;
    dx: number;
}

class Placer {
    placed = new Map<string, Point>();
    forcedPlacements = 0;
    /** Number of unhappy or custom flows taken from the start to reach an object; 0 is the main row. */
    private levels = new Map<string, number>();
    /** How many more placements may be tried before branches simply take their first choice (see tryLayout). */
    private attemptsLeft = MAX_ATTEMPTS;
    /** Merges that were reached, waiting until everything that flows into them has been placed. */
    private pendingMerges = new Set<string>();
    /** Lines found running through something by lineCost, counted for mergeCrosses. */
    private crossings = 0;

    constructor(
        private readonly graph: Graph,
        private readonly ids: Set<string>,
        private readonly settings: Settings
    ) {
        this.arrowLength = settings.arrowLength;
        this.tolerance = settings.tolerance;
        this.variableLabelGap = settings.variableLabelGap;
    }

    /** Base spacing: the arrow length after an action, also used between unconnected objects. */
    private readonly arrowLength: number;
    private readonly tolerance: number;
    private readonly variableLabelGap: number;

    /** Length of an arrow leaving the given object: longer after a decision. */
    private gap(originId: string): number {
        return arrowLengthFrom(this.obj(originId), this.settings);
    }

    layoutAll(starts: MfObject[]) {
        for (const start of starts) this.layoutFrom(start.$ID, start.relativeMiddlePoint, true, 0);
        while (this.pendingMerges.size > 0) {
            const pending = [...this.pendingMerges];
            const next = pending.find(id => this.mergeInputs(id).every(f => this.placed.has(f.origin))) ?? pending[0];
            this.pendingMerges.delete(next);
            if (!this.placed.has(next)) this.placeMerge(next);
        }
        this.replaceConnectingMerges();
        this.lowerBranchesUnderObstacles();
        this.dropDeadEndsBackDown();
        this.lowerBlocksAcrossLines();
        this.sidestepUpOutcomes();
    }

    /**
     * Fallback for lines that still run through an object, or cross each other: the branch the line comes from (from
     * where an unhappy flow starts it, with everything only it leads to) moves as a whole, as long as that leaves fewer
     * lines running through objects (or as many, and fewer lines crossing) and nothing overlaps. It moves down a row at a
     * time, or flips over to the other side of its decision, straight above it (and further up a row at a time): of
     * those, the spot with the fewest lines through objects and crossing wins, and of equal ones the shortest arrow
     * into the branch (down when that is as short). A branch is placed before the merges its lines go to, so it can end
     * up where such a line has no way through.
     */
    private lowerBlocksAcrossLines() {
        const crossing = () => this.lineTrouble();
        for (let round = 0; round < 10; round++) {
            const current = crossing();
            if (current.score === 0) return;
            // The branch the line comes from, or else a branch it runs through, moves; for lines that cross, the branch
            // either comes from.
            const starts = new Set<string>();
            const ids = [...current.through.flatMap(p => [p.flow.origin, ...p.ids]), ...current.crossed.flat().map(f => f.origin)];
            for (const id of ids) {
                const start = this.branchStart(id);
                if (start) starts.add(start);
            }
            const before = new Map(this.placed);
            let best: { placed: Map<string, Point>; score: number; arrow: number } | undefined;
            for (const start of starts) {
                const block = this.blockFrom(start);
                const at = before.get(start)!;
                const into = (this.graph.incoming.get(start) ?? []).find(f => isUnhappy(f) && before.has(f.origin));
                const origin = into && before.get(into.origin)!;
                const shifts: number[] = [];
                for (let row = 1; row <= MAX_EXTRA_ROWS; row++) shifts.push(row * this.arrowLength);
                // Over to the other side: a branch hanging straight down from its decision goes straight up instead.
                if (into && origin && at.y > origin.y && Math.abs(at.x - origin.x) <= this.tolerance) {
                    const up = origin.y - this.above(into.origin) - this.gap(into.origin) - this.below(start);
                    for (let row = 0; row <= MAX_EXTRA_ROWS; row++) shifts.push(up - row * this.arrowLength - at.y);
                }
                for (const dy of shifts) {
                    const moved = new Map(before);
                    for (const n of block) moved.set(n, { x: before.get(n)!.x, y: before.get(n)!.y + dy });
                    this.placed = new Map([...moved].filter(([n]) => !block.has(n)));
                    const blocked = [...block].some(n => this.collides(n, moved.get(n)!));
                    this.placed = moved;
                    const score = blocked ? Infinity : crossing().score;
                    const arrow = origin ? Math.abs(at.y + dy - origin.y) : Math.abs(dy);
                    if (score < current.score && (!best || score < best.score || (score === best.score && arrow < best.arrow))) best = { placed: moved, score, arrow };
                    this.placed = before;
                }
            }
            if (!best) return;
            this.placed = best.placed;
        }
    }

    /**
     * A decision straight below what its unhappy flow comes from, with an outcome that goes up through that: the
     * decision (with everything only it leads to) moves right, next to it, and the unhappy flow comes in from the left.
     * Only when nothing overlaps and fewer lines are in trouble.
     */
    private sidestepUpOutcomes() {
        for (const flow of this.graph.flows) {
            if (!isUnhappy(flow) || this.obj(flow.destination).$Type !== "Microflows$ExclusiveSplit") continue;
            const o = this.placed.get(flow.origin);
            const d = this.placed.get(flow.destination);
            if (!o || !d || d.y <= o.y || Math.abs(d.x - o.x) > this.tolerance) continue;
            const upThrough = (this.graph.outgoing.get(flow.destination) ?? []).some(
                f => this.placed.has(f.destination) && this.plannedLine(f).ids.includes(flow.origin)
            );
            if (!upThrough) continue;
            const before = this.snapshot();
            const trouble = this.lineTrouble().score;
            const block = this.blockFrom(flow.destination);
            const dx = o.x + this.across(flow.origin, flow.destination) - d.x;
            const moved = new Map(this.placed);
            for (const n of block) moved.set(n, { x: this.placed.get(n)!.x + dx, y: this.placed.get(n)!.y });
            this.placed = new Map([...moved].filter(([n]) => !block.has(n)));
            const blocked = [...block].some(n => this.collides(n, moved.get(n)!));
            this.placed = moved;
            if (!blocked) {
                // The merges the moved objects go into find their spot again, with what follows them.
                const merges = [...block].flatMap(n => (this.graph.outgoing.get(n) ?? []).map(f => f.destination)).filter(m => !block.has(m) && this.obj(m).$Type === MERGE);
                for (const m of new Set(merges)) {
                    const after = this.blockFrom(m);
                    for (const n of after) this.placed.delete(n);
                    this.placeMerge(m);
                }
            }
            if (blocked || this.forcedPlacements > before.forced || this.lineTrouble().score >= trouble) this.restore(before);
        }
    }

    /**
     * Lines, as lineCost plans them between the placed objects, that run through an object and pairs that cross each
     * other, with a score: lines through objects weigh more than any number of crossings; a line closer than an arrow
     * length to an object (or through its label) counts as one crossing.
     */
    private lineTrouble() {
        const flows = this.graph.flows.filter(f => this.placed.has(f.origin) && this.placed.has(f.destination));
        const planned = flows.map(f => ({ flow: f, ...this.plannedLine(f) }));
        const through = planned.filter(p => p.ids.length > 0);
        const crossed = planned.flatMap((p, i) =>
            planned
                .slice(i + 1)
                .filter(q => ![q.flow.origin, q.flow.destination].some(e => e === p.flow.origin || e === p.flow.destination) && polylinesCross(p.route, q.route))
                .map(q => [p.flow, q.flow])
        );
        const close = planned.filter(p => p.ids.length === 0 && this.plannedLine(p.flow, false).ids.length > 0);
        return { through, crossed, score: through.length * flows.length * flows.length + crossed.length + close.length };
    }

    /**
     * Branches that went up to leave the row below free for an earlier branch's way back to its merge (see
     * inWayOfEarlierRejoin) go back down, right under their decision, where that turns out to be free: the merge and
     * what follows it only take a few places on that row. Only when that leaves no more lines in trouble.
     */
    private dropDeadEndsBackDown() {
        for (const [start, originId] of this.upForRejoin) {
            const p = this.placed.get(originId);
            const at = this.placed.get(start);
            if (!p || !at || at.y >= p.y) continue;
            const before = this.snapshot();
            const score = this.lineTrouble().score;
            const block = this.blockFrom(start);
            for (const n of block) this.placed.delete(n);
            const down = { x: p.x, y: p.y + this.below(originId) + this.gap(originId) + this.above(start) };
            const placed = this.tryLayout(start, down, this.levels.get(start) ?? 0);
            if (!placed || [...block].some(n => !this.placed.has(n)) || this.lineTrouble().score > score) this.restore(before);
        }
    }

    /**
     * A flow's line as lineCost plans it between the placed objects, with the objects it really runs through (`exact`),
     * or else those it comes closer than an arrow length to (or through whose label it runs).
     */
    private plannedLine(flow: SequenceFlow, exact = true): { ids: string[]; route: Point[] } {
        const crossed: { ids: string[]; exact: boolean; route?: Point[] } = { ids: [], exact };
        this.lineCost(flow, flow.origin, this.placed.get(flow.origin)!, flow.destination, this.placed.get(flow.destination)!, 0, undefined, crossed);
        return { ids: crossed.ids, route: crossed.route ?? [] };
    }

    /**
     * Where the branch an object is on starts: back along its inputs (at a merge, the one on its row) to the object an
     * unhappy flow leads into.
     */
    private branchStart(id: string): string | undefined {
        const seen = new Set<string>();
        for (let current = id; !seen.has(current); ) {
            seen.add(current);
            const incoming = (this.graph.incoming.get(current) ?? []).filter(f => this.placed.has(f.origin));
            if (incoming.some(isUnhappy)) return current;
            const y = this.placed.get(current)!.y;
            const along = incoming.length === 1 ? incoming[0] : incoming.find(f => Math.abs(this.placed.get(f.origin)!.y - y) <= this.tolerance);
            if (!along) return undefined;
            current = along.origin;
        }
        return undefined;
    }

    /** An object and everything after it that only it leads to (every input comes from within). */
    private blockFrom(start: string): Set<string> {
        const block = new Set([...this.reachableFrom(start)].filter(n => this.placed.has(n)));
        for (let changed = true; changed; ) {
            changed = false;
            for (const n of block) {
                const outside = (this.graph.incoming.get(n) ?? []).some(f => this.placed.has(f.origin) && !block.has(f.origin));
                if (n !== start && outside) {
                    block.delete(n);
                    changed = true;
                }
            }
        }
        return block;
    }

    /**
     * A branch that rejoins a merge from below (or on its own row) runs along its row and then up into the merge. When
     * that line would pass through or closer than an arrow length under another object (a loop, or another branch on
     * the same row), the branch row moves down until it is clear.
     */
    private lowerBranchesUnderObstacles() {
        for (const [mergeId, m] of [...this.placed]) {
            if (this.obj(mergeId).$Type !== MERGE) continue;
            for (const flow of this.mergeInputs(mergeId)) {
                const o = this.placed.get(flow.origin);
                if (!o || o.y < m.y - this.tolerance || m.x <= o.x) continue;
                // Only the end of a row moves with what comes before it; an origin whose row continues stays.
                const continues = (this.graph.outgoing.get(flow.origin) ?? []).some(
                    f => f !== flow && Math.abs((this.placed.get(f.destination)?.y ?? Infinity) - o.y) <= this.tolerance
                );
                if (continues) continue;
                const row = this.branchRow(flow.origin);
                // A row with enumeration/inheritance outcomes hanging off it stays: those keep their offset to the decision.
                const hasCustomOutcomes = row.some(n => (this.graph.outgoing.get(n) ?? []).some(isCustomCase));
                if (row.length === 0 || hasCustomOutcomes) continue;
                const lineLeft = o.x + this.right(flow.origin);
                const lineRight = m.x;
                // Below everything that reaches up to within an arrow length under the line, again for what then is in the way.
                let neededY = o.y;
                for (let changed = true; changed; ) {
                    changed = false;
                    for (const [n, q] of this.placed) {
                        if (n === mergeId || row.includes(n)) continue;
                        const r = spacingRect(this.obj(n), q, this.variableLabelGap);
                        if (r.right <= lineLeft || r.left >= lineRight || r.top >= neededY + this.arrowLength) continue;
                        if (r.bottom + this.arrowLength > neededY + 0.5) {
                            neededY = r.bottom + this.arrowLength;
                            changed = true;
                        }
                    }
                }
                if (neededY <= o.y + 0.5) continue;
                const shift = neededY - o.y;
                const before = new Map(this.placed);
                for (const n of row) {
                    const q = this.placed.get(n)!;
                    this.placed.set(n, { x: q.x, y: q.y + shift });
                }
                const moved = this.placed;
                this.placed = new Map([...moved].filter(([n]) => !row.includes(n)));
                const blocked = row.some(n => this.collides(n, moved.get(n)!));
                this.placed = blocked ? before : moved;
            }
        }
    }

    /**
     * An object and the objects before it on the same row, back to where an unhappy flow came down into that row.
     * Empty when the row does not start that way (e.g. an enumeration outcome, which keeps the developer's layout).
     */
    private branchRow(id: string): string[] {
        const row = [id];
        const y = this.placed.get(id)!.y;
        for (let current = id; ; ) {
            const incoming = (this.graph.incoming.get(current) ?? []).filter(f => this.placed.has(f.origin));
            if (incoming.length !== 1) return [];
            const flow = incoming[0];
            if (Math.abs(this.placed.get(flow.origin)!.y - y) > this.tolerance) {
                return isUnhappy(flow) ? row : [];
            }
            if (isCustomCase(flow) || row.includes(flow.origin)) return [];
            row.push(flow.origin);
            current = flow.origin;
        }
    }

    /**
     * Places an object and, recursively, everything after it (merges are only queued). Returns false when something
     * would overlap; the caller then restores its snapshot and tries another position. With `force`, overlaps are accepted.
     */
    private layoutFrom(id: string, p: Point, force: boolean, level: number): boolean {
        if (this.placed.has(id)) return true;
        if (!force && this.collides(id, p)) return false;
        this.placed.set(id, p);
        this.levels.set(id, level);
        return this.placeOutgoing(id, p, force, level);
    }

    /** Places what comes after an object that is in place: the chain to its right, its branches and custom outcomes. */
    private placeOutgoing(id: string, p: Point, force: boolean, level: number): boolean {
        const start = this.snapshot();
        if (!this.placeOutgoingOnce(id, p, force, level)) return false;
        if (this.forcedPlacements === start.forced) return true;
        // Something could only be placed overlapping. When the branches hanging down from what follows on this row are
        // in the way, those go up instead, if that leaves fewer overlaps.
        const row = [...this.placed.keys()].filter(n => !start.placed.has(n) && n !== id && Math.abs(this.placed.get(n)!.y - p.y) <= this.tolerance);
        const down = row.flatMap(n =>
            (this.graph.outgoing.get(n) ?? [])
                .filter(f => isUnhappy(f) && this.placed.has(f.destination) && !start.placed.has(f.destination) && this.placed.get(f.destination)!.y > p.y)
                .map(f => f.destination)
                .filter(d => !this.upFirst.has(d))
        );
        if (down.length === 0) return true;
        const result = this.snapshot();
        const overlapping = this.overlapCount(start);
        this.restore(start);
        for (const d of down) this.upFirst.add(d);
        if (this.placeOutgoingOnce(id, p, force, level) && this.overlapCount(start) < overlapping) return true;
        for (const d of down) this.upFirst.delete(d);
        this.restore(result);
        return true;
    }

    /** How many objects placed since `start` overlap another object. */
    private overlapCount(start: ReturnType<Placer["snapshot"]>): number {
        const added = [...this.placed].filter(([n]) => !start.placed.has(n));
        return added.filter(([n, q]) => {
            const r = rectAt(this.obj(n), q);
            return [...this.placed].some(([m, o]) => {
                if (m === n) return false;
                const other = rectAt(this.obj(m), o);
                return r.left < other.right && other.left < r.right && r.top < other.bottom && other.top < r.bottom;
            });
        }).length;
    }

    /** Branches that go up first: they were in the way of a branch placed after them (see placeOutgoing). */
    private upFirst = new Set<string>();

    /** Branches (their first object) that went up for an earlier branch's way back to its merge, with their decision. */
    private upForRejoin = new Map<string, string>();

    private placeOutgoingOnce(id: string, p: Point, force: boolean, level: number): boolean {
        const forward: SequenceFlow[] = [];
        const branches: SequenceFlow[] = [];
        const custom: SequenceFlow[] = [];
        const keptTrue: SequenceFlow[] = [];
        const keptFalse: SequenceFlow[] = [];
        for (const flow of this.graph.outgoing.get(id) ?? []) {
            if (!this.ids.has(flow.destination) || this.placed.has(flow.destination)) continue;
            if (this.obj(flow.destination).$Type === "Microflows$ExclusiveMerge") this.pendingMerges.add(flow.destination);
            else if (keepsDecisionOutcome(flow, this.settings)) (isUnhappy(flow) ? keptFalse : keptTrue).push(flow);
            else if (keepsBranchDirection(flow, this.graph, this.settings)) keptFalse.push(flow);
            else if (isCustomCase(flow)) custom.push(flow);
            else if (isUnhappy(flow) || this.continuesBranch(flow)) branches.push(flow);
            else forward.push(flow);
        }
        // Only one flow can continue on the same row; any extra keeps its current relative position.
        custom.push(...forward.splice(1));

        // The forward chain goes first so that branches are placed around it.
        for (const flow of forward) {
            const next = { x: p.x + this.across(id, flow.destination), y: p.y };
            if (this.placeWithRoomForBranch(flow.destination, next, level, force)) continue;
            const before = this.snapshot();
            if (!this.layoutFrom(flow.destination, next, force, level)) return false;
            this.makeRoomForOwnBranch(id, p, branches, flow.destination, next, level, force, before);
        }
        for (const flow of keptTrue) {
            // A true outcome goes in the direction it was drawn from the decision, at the arrow length, or in line on the
            // row when that spot is taken; either way it continues the main row (placed before the branches, at its level).
            if (this.tryLayout(flow.destination, this.drawnDirection(flow, id, p), level)) continue;
            const inline = { x: p.x + this.across(id, flow.destination), y: p.y };
            if (!this.layoutFrom(flow.destination, inline, force, level)) return false;
        }
        for (const flow of keptFalse) {
            // A false outcome in the direction it was drawn, at the arrow length, or as a normal branch when that is taken.
            if (this.tryLayout(flow.destination, this.drawnDirection(flow, id, p), level + 1)) continue;
            branches.push(flow);
        }
        for (const flow of branches) {
            // The end of a short branch continues in the branch's direction. A branch the developer drew upward stays up.
            const into = this.graph.incoming.get(id)?.[0];
            const drawnUp =
                !isBranchEnd(flow, this.graph) && this.obj(flow.destination).relativeMiddlePoint.y < this.obj(id).relativeMiddlePoint.y - this.tolerance;
            const preferUp =
                (isBranchEnd(flow, this.graph) && into !== undefined && (this.placed.get(into.origin)?.y ?? p.y) > p.y) ||
                this.loopsBackOverBranch(id, flow) ||
                this.inWayOfEarlierRejoin(id, flow) ||
                this.upFirst.has(flow.destination);
            if (!this.placeBranch(id, p, flow.destination, force, level + 1, preferUp, drawnUp)) return false;
            if (this.inWayOfEarlierRejoin(id, flow) && (this.placed.get(flow.destination)?.y ?? p.y) < p.y) this.upForRejoin.set(flow.destination, id);
        }
        for (const flow of custom) {
            if (!this.placeCustom(id, p, flow.destination, force, level + 1)) return false;
        }
        return true;
    }

    /**
     * Places an object further right than `p` when that lets its branch stand on its first row, next to a branch that
     * is in the way there now (decisions in a row whose branches are wider than the gap between them). Returns false,
     * with nothing placed, when that does not apply or does not work out.
     */
    private placeWithRoomForBranch(id: string, p: Point, level: number, force: boolean): boolean {
        const branch = (this.graph.outgoing.get(id) ?? []).find(
            f => isUnhappy(f) && this.ids.has(f.destination) && !this.placed.has(f.destination) && this.obj(f.destination).$Type !== "Microflows$ExclusiveMerge"
        );
        if (!branch) return false;
        const [[, first]] = this.branchColumn(id, p, branch);
        const firstRow = first.y;
        const shift = this.roomForBranch(branch.destination, first);
        if (shift <= 0 || shift > MAX_BRANCH_SHIFT) return false;
        const before = this.snapshot();
        if (this.attempt(id, { x: p.x + shift, y: p.y }, level, force) && Math.abs(this.placed.get(branch.destination)!.y - firstRow) < 0.5) return true;
        this.restore(before);
        return false;
    }

    /**
     * When this object's branch cannot stand on its first row because the branch of what follows it (placed since
     * `before`) is in the way there, places what follows further right instead: a longer arrow, both branches on one row.
     * Keeps the normal placement when that does not apply or does not clear the way.
     */
    private makeRoomForOwnBranch(
        id: string,
        p: Point,
        branches: SequenceFlow[],
        nextId: string,
        next: Point,
        level: number,
        force: boolean,
        before: ReturnType<Placer["snapshot"]>
    ) {
        const branch = branches.find(f => isUnhappy(f) && !this.placed.has(f.destination) && this.obj(f.destination).$Type !== "Microflows$ExclusiveMerge");
        if (!branch) return;
        const column = this.branchColumn(id, p, branch);
        const spot = column[0][1];
        const following = new Set([...this.placed.keys()].filter(k => !before.placed.has(k)));
        // Every object of the branch, where it will stand when the branch runs straight down (a short branch), or up.
        let shift = 0;
        for (const [n, at] of column) shift = Math.max(shift, this.roomOnRight(n, at, following));
        if (shift <= 0 || shift > MAX_BRANCH_SHIFT) return;
        const normal = this.snapshot();
        this.restore(before);
        if (this.attempt(nextId, { x: next.x + shift, y: next.y }, level, force) && !this.collides(branch.destination, spot)) return;
        this.restore(normal);
    }

    /**
     * Where a branch's first object stands: one arrow below its decision (at `p`), or above it for a branch that loops
     * back over another branch (see loopsBackOverBranch). Only a branch going down continues in a column.
     */
    private branchColumn(originId: string, p: Point, branch: SequenceFlow): [string, Point][] {
        const id = branch.destination;
        if (this.loopsBackOverBranch(originId, branch, p)) return [[id, { x: p.x, y: p.y - this.above(originId) - this.gap(originId) - this.below(id) }]];
        return this.straightDown(id, { x: p.x, y: p.y + this.below(originId) + this.gap(originId) + this.above(id) });
    }

    /** Places an object and what follows it: as an attempt that may fail, or forced (the main row always gets placed). */
    private attempt(id: string, p: Point, level: number, force: boolean): boolean {
        return force ? this.layoutFrom(id, p, true, level) : this.tryLayout(id, p, level);
    }

    /** An object at `p` and, for a short branch, the objects after it where they will stand: straight below it. */
    private straightDown(id: string, p: Point): [string, Point][] {
        const column: [string, Point][] = [[id, p]];
        for (let current = id, at = p; ; ) {
            const next = (this.graph.outgoing.get(current) ?? []).filter(f => this.ids.has(f.destination) && !this.placed.has(f.destination));
            if (next.length !== 1 || !this.continuesBranch(next[0]) || column.some(([n]) => n === next[0].destination)) return column;
            const id2 = next[0].destination;
            at = { x: at.x, y: at.y + this.below(current) + this.gap(current) + this.above(id2) };
            column.push([id2, at]);
            current = id2;
        }
    }

    /**
     * How far the objects in `movable` must move right for an object at `p` to stand clear of them on its row (0 when
     * nothing is in the way, or something that does not move is).
     */
    private roomOnRight(id: string, p: Point, movable: Set<string>): number {
        let shift = 0;
        for (const { r, other, otherId, gap } of this.closeBy(id, p)) {
            if (r.right + gap <= other.left) continue;
            // Moving right helps only for what stands mostly to the right (a wide label may start further left).
            if (!movable.has(otherId) || middle(other) <= middle(r)) return 0;
            shift = Math.max(shift, r.right + gap - other.left);
        }
        return shift;
    }

    /**
     * How far an object at `p` must move right to clear what is placed to its left on its row (0 when nothing is in the
     * way, or something to its right is, which moving right does not solve).
     */
    private roomForBranch(id: string, p: Point): number {
        let shift = 0;
        for (const { r, other, gap } of this.closeBy(id, p)) {
            if (other.right + gap <= r.left) continue;
            // Moving right helps only to clear what stands mostly to the left.
            if (middle(other) >= middle(r)) return 0;
            shift = Math.max(shift, other.right + gap - r.left);
        }
        return shift;
    }

    /**
     * Pairs of an object's box or label at `p` and a placed box or label close enough beside it (or, for a label, just
     * above or below it) to matter, each with the sideways gap they need: the clearance from `collides`, less what the
     * height between them already provides.
     */
    private closeBy(id: string, p: Point): { r: Rect; other: Rect; otherId: string; gap: number }[] {
        const ownBox = rectAt(this.obj(id), p);
        const ownLabel = labelRect(this.obj(id), p);
        const pairs: { r: Rect; other: Rect; otherId: string; gap: number }[] = [];
        for (const [otherId, q] of this.placed) {
            const otherBox = rectAt(this.obj(otherId), q);
            const otherLabel = labelRect(this.obj(otherId), q);
            const candidates: [Rect | undefined, Rect | undefined, boolean][] = [
                [ownBox, otherBox, false],
                [ownBox, otherLabel, true],
                [ownLabel, otherBox, true],
                [ownLabel, otherLabel, true]
            ];
            for (const [r, other, label] of candidates) {
                if (!r || !other) continue;
                const sideBySide = r.top < other.bottom && other.top < r.bottom;
                // Boxes only count beside each other; a label also just above or below (it hangs under its box).
                if (!label && !sideBySide) continue;
                const margin = label ? (sideBySide ? SIDE_MARGIN : LABEL_MARGIN) : this.requiredDistance(id, otherId, r, other);
                const height = Math.max(0, other.top - r.bottom, r.top - other.bottom);
                if (height >= margin) continue;
                // Half a pixel to spare, so the result passes `collides` despite rounding.
                pairs.push({ r, other, otherId, gap: Math.sqrt(margin * margin - height * height) + 0.5 });
            }
        }
        return pairs;
    }

    /**
     * Where a branch leads back to: following it (through merges) to the first object already placed, when that lies
     * left of the decision the branch starts at. Undefined for a branch that does not loop back.
     */
    private loopBackTarget(originId: string, branch: SequenceFlow, at = this.placed.get(originId)!): string | undefined {
        const seen = new Set<string>([originId]);
        for (let current = branch.destination; !seen.has(current); ) {
            seen.add(current);
            if (this.placed.has(current)) return this.placed.get(current)!.x < at.x ? current : undefined;
            const outgoing = (this.graph.outgoing.get(current) ?? []).filter(f => this.ids.has(f.destination));
            if (outgoing.length !== 1) return undefined;
            current = outgoing[0].destination;
        }
        return undefined;
    }

    /**
     * Whether a branch loops back (to the left) past another branch hanging down from the row in between: its line back
     * would cross that branch's line, so it goes up instead and loops back over the top. Branches that loop back to the
     * same place go up alike, so they do not count.
     */
    /**
     * Whether a branch that ends (it reaches no merge) would hang down in the way of a branch from earlier on the row
     * that still has to go back to a merge not on the row after this decision: that branch's line, and the merge with
     * what follows it, need the row below. Such a dead-end branch goes up instead.
     */
    private inWayOfEarlierRejoin(originId: string, branch: SequenceFlow): boolean {
        if (!isUnhappy(branch)) return false;
        const own = this.reachableFrom(branch.destination);
        if ([...own].some(n => this.obj(n).$Type === MERGE)) return false;
        const at = this.placed.get(originId)!;
        const after = this.reachableFrom(originId);
        // Back along the row, to where it starts.
        const seen = new Set<string>([originId]);
        for (let current = originId; ; ) {
            const into = (this.graph.incoming.get(current) ?? []).filter(f => !isUnhappy(f) && !isCustomCase(f) && this.ids.has(f.origin));
            const along = into.find(f => this.placed.has(f.origin) && Math.abs(this.placed.get(f.origin)!.y - at.y) <= this.tolerance);
            if (!along || seen.has(along.origin)) return false;
            current = along.origin;
            seen.add(current);
            for (const f of this.graph.outgoing.get(current) ?? []) {
                if (!isUnhappy(f) || !this.ids.has(f.destination) || this.placed.has(f.destination)) continue;
                const merges = [...this.reachableFrom(f.destination)].filter(n => this.obj(n).$Type === MERGE && !this.placed.has(n));
                if (merges.some(m => !after.has(m))) return true;
            }
        }
    }

    private loopsBackOverBranch(originId: string, branch: SequenceFlow, at = this.placed.get(originId)!): boolean {
        const target = this.loopBackTarget(originId, branch, at);
        if (!target) return false;
        // Back along the row from the decision to where the branch loops back to.
        const between: string[] = [];
        for (let current = originId; current !== target; ) {
            const into = (this.graph.incoming.get(current) ?? []).filter(f => !isUnhappy(f) && !isCustomCase(f) && this.ids.has(f.origin));
            const along = into.find(f => this.placed.has(f.origin) && Math.abs(this.placed.get(f.origin)!.y - at.y) <= this.tolerance);
            if (!along || between.includes(along.origin)) return false;
            current = along.origin;
            if (current !== target) between.push(current);
        }
        return between.some(n =>
            (this.graph.outgoing.get(n) ?? []).some(f => isUnhappy(f) && this.ids.has(f.destination) && this.loopBackTarget(n, f) !== target)
        );
    }

    /** A flow inside a short branch that goes down (or up), not one drawn sideways from its decision. */
    private continuesBranch(flow: SequenceFlow): boolean {
        const start = shortBranchStart(flow, this.graph);
        return !!start && !runsSideways(start, this.graph, id => this.placed.get(id) ?? this.obj(id).relativeMiddlePoint);
    }

    /**
     * Down first, also further down past whatever is in the way; up only when nothing below fits. With `preferUp` (the
     * rest of a branch that goes up) up comes first. With `drawnUp` (the developer drew the branch upward) the branch only
     * goes down if that takes at most one extra arrow length; otherwise it stays up.
     */
    private placeBranch(originId: string, p: Point, id: string, force: boolean, level: number, preferUp = false, drawnUp = false): boolean {
        if (this.placed.has(id)) return true;
        const down = p.y + this.below(originId) + this.gap(originId) + this.above(id);
        const up = p.y - this.above(originId) - this.gap(originId) - this.below(id);
        // Something in the way below is no reason to go up yet: first try just below it.
        const pastObstacles = this.belowObstacles(id, { x: p.x, y: down });
        const downwards = pastObstacles === undefined ? [down] : [down, pastObstacles];
        for (let row = 1; row <= MAX_EXTRA_ROWS; row++) downwards.push(Math.max(down, pastObstacles ?? down) + row * this.arrowLength);
        // Below everything there is always room: going up is only for when that does not work out either.
        const belowAll = this.belowEverything(id);
        if (belowAll > downwards[downwards.length - 1]) downwards.push(belowAll);
        const nearby = downwards.filter(y => y <= down + this.gap(originId));
        const candidates = preferUp
            ? [up, ...downwards]
            : drawnUp
              ? [...nearby, up, ...downwards.filter(y => !nearby.includes(y))]
              : [...downwards, up];

        // Spots the straight line from the origin can reach without running through something come first.
        const clear = candidates.filter(y => this.columnClear(originId, p, id, y));
        for (const y of [...clear, ...candidates.filter(y => !clear.includes(y))]) {
            if (this.tryLayout(id, { x: p.x, y }, level)) return true;
        }
        if (!force) return false;
        this.forcedPlacements++;
        return this.layoutFrom(id, { x: p.x, y: down }, true, level);
    }

    /** Whether the vertical line from an origin at `p` to `id` straight below or above it, at height `y`, passes nothing placed. */
    private columnClear(originId: string, p: Point, id: string, y: number): boolean {
        const line = y > p.y
            ? [{ x: p.x, y: p.y + this.below(originId) }, { x: p.x, y: y - this.above(id) }]
            : [{ x: p.x, y: p.y - this.above(originId) }, { x: p.x, y: y + this.below(id) }];
        for (const [otherId, q] of this.placed) {
            if (otherId === originId) continue;
            const label = labelRect(this.obj(otherId), q);
            if (routeCrosses(line, rectAt(this.obj(otherId), q)) || (label && routeCrosses(line, label))) return false;
        }
        return true;
    }

    /**
     * Where a flow's destination goes when the flow keeps the side it leaves its origin (now at `p`) by, as drawn: straight
     * out from that side, one arrow length away.
     */
    private drawnDirection(flow: SequenceFlow, originId: string, p: Point): Point {
        const id = flow.destination;
        const gap = this.gap(originId);
        switch (flow.originConnectionIndex) {
            case BOTTOM:
                return { x: p.x, y: p.y + this.below(originId) + gap + this.above(id) };
            case TOP:
                return { x: p.x, y: p.y - this.above(originId) - gap - this.below(id) };
            case LEFT:
                return { x: p.x - this.across(id, originId, gap), y: p.y };
            default:
                return { x: p.x + this.across(originId, id, gap), y: p.y };
        }
    }

    /** Where an object goes when it keeps the offset to `originId` (now at `p`) that the developer drew. */
    private drawnOffset(originId: string, p: Point, id: string): Point {
        const origin = this.obj(originId).relativeMiddlePoint;
        const current = this.obj(id).relativeMiddlePoint;
        return { x: p.x + current.x - origin.x, y: p.y + current.y - origin.y };
    }

    /** Enumeration/inheritance outcomes keep the offset the developer gave them. */
    private placeCustom(originId: string, p: Point, id: string, force: boolean, level: number): boolean {
        if (this.placed.has(id)) return true;
        const target = this.drawnOffset(originId, p, id);
        if (this.tryLayout(id, target, level)) return true;
        if (!force) return false;
        // Closer than the usual spacing is the developer's choice here; only real overlaps are reported.
        if (this.collides(id, target, 0)) this.forcedPlacements++;
        return this.layoutFrom(id, target, true, level);
    }

    /**
     * Tries every sensible spot for a merge (straight above or below an input, right of all inputs, on existing rows)
     * and takes the cheapest free one: few bends, short lines, no lines through objects, close to the main input's row.
     */
    private placeMerge(id: string) {
        const inputs = this.placedInputs(id);
        if (inputs.length === 0) return;
        const level = this.mainInput(inputs).level;
        if (this.placeUnderTarget(id, inputs, level)) return;
        const score = (points: Point[]) => points.map(p => ({ p, cost: this.mergeCost(id, p, inputs) })).sort((a, b) => a.cost - b.cost);
        let candidates = score(this.mergeCandidates(id, inputs));
        // When every usual spot has a line through something, or only works by going over the top, look further right;
        // also before settling for a spot above the main input's row because the spots on it turn out not to fit (what
        // follows the merge runs into something there).
        let widened = candidates.length > 0 && candidates[0].cost >= ABOVE_COST;
        if (widened) candidates = score(this.mergeCandidates(id, inputs, true));
        const preferredY = this.preferredY(id, this.mainInput(inputs));
        for (let i = 0; i < candidates.length; i++) {
            const { p } = candidates[i];
            if (!widened && p.y < preferredY - this.tolerance) {
                widened = true;
                const tried = new Set(candidates.slice(0, i).map(c => `${c.p.x},${c.p.y}`));
                // Only spots without a line through something: those are no better than going above.
                const further = score(this.mergeCandidates(id, inputs, true)).filter(c => !tried.has(`${c.p.x},${c.p.y}`) && !this.mergeCrosses(id, c.p, inputs));
                candidates = [...candidates.slice(0, i), ...further, ...candidates.slice(i)];
                i--;
                continue;
            }
            if (this.tryLayout(id, p, level)) {
                this.alignUnhappyInput(id, inputs, p);
                return;
            }
        }
        this.forcedPlacements++;
        this.layoutFrom(id, candidates[0].p, true, level);
    }

    /**
     * A merge that only gathers loop-backs, leading back to something further left, goes right under (or over) that:
     * its line runs straight up (or down), and the loop-backs come in from the right. Preferably on the row they come
     * from, so they come in level instead of hooking into it; else on the first row down where it fits.
     */
    private placeUnderTarget(id: string, inputs: MergeInput[], level: number): boolean {
        if (!this.gathersLoopBacks(id)) return false;
        const outgoing = (this.graph.outgoing.get(id) ?? []).filter(f => this.ids.has(f.destination));
        const target = outgoing.length === 1 ? this.placed.get(outgoing[0].destination) : undefined;
        if (!target || !inputs.every(i => i.origin.x > target.x)) return false;
        const first = target.y + this.below(outgoing[0].destination) + this.arrowLength + this.above(id);
        const firstAbove = target.y - this.above(outgoing[0].destination) - this.arrowLength - this.below(id);
        const ys = new Set([...inputs.map(i => i.origin.y), ...[...this.placed.values()].map(q => q.y)].filter(y => y >= first - this.tolerance));
        const rows = [...new Set(inputs.map(i => i.origin.y))]
            .filter(y => y >= first - this.tolerance || y <= firstAbove + this.tolerance)
            .sort((a, b) => Math.abs(a - target.y) - Math.abs(b - target.y));
        for (const y of [...rows, first, ...[...ys].sort((a, b) => a - b)]) {
            if (this.tryLayout(id, { x: target.x, y }, level)) return true;
        }
        return false;
    }

    /** A merge whose every input comes from further along the flow. */
    private gathersLoopBacks(id: string): boolean {
        const downstream = this.reachableFrom(id);
        const incoming = (this.graph.incoming.get(id) ?? []).filter(f => this.ids.has(f.origin));
        return incoming.length > 0 && incoming.every(f => downstream.has(f.origin));
    }

    /**
     * Once everything is placed, a merge that only leads into another merge moves to its cheapest spot again,
     * now that all lines around it are known.
     */
    private replaceConnectingMerges() {
        for (let pass = 0; pass < 2; pass++) {
            for (const id of [...this.placed.keys()]) {
                if (!this.isConnectingMerge(id) || this.gathersLoopBacks(id)) continue;
                const inputs = this.placedInputs(id);
                if (inputs.length === 0) continue;

                const current = this.placed.get(id)!;
                this.placed.delete(id);
                let best = { p: current, cost: this.mergeCost(id, current, inputs) };
                for (const p of this.mergeCandidates(id, inputs)) {
                    if (this.collides(id, p)) continue;
                    const cost = this.mergeCost(id, p, inputs);
                    if (cost < best.cost - 0.5) best = { p, cost };
                }
                this.placed.set(id, best.p);
            }
        }
    }

    /** A merge whose only way out leads into another merge. */
    private isConnectingMerge(id: string): boolean {
        if (this.obj(id).$Type !== MERGE) return false;
        const outgoing = (this.graph.outgoing.get(id) ?? []).filter(f => this.ids.has(f.destination));
        return outgoing.length === 1 && this.obj(outgoing[0].destination).$Type === MERGE;
    }

    private placedInputs(id: string): MergeInput[] {
        return this.mergeInputs(id)
            .filter(f => this.placed.has(f.origin))
            .map(flow => {
                const happy = !isUnhappy(flow) && !isCustomCase(flow);
                return { flow, origin: this.placed.get(flow.origin)!, happy, level: this.levels.get(flow.origin)! + (happy ? 0 : 1) };
            });
    }

    /** The input closest to the main row. An activity's row wins over another merge's, as merges may still move. */
    private mainInput(inputs: MergeInput[]): MergeInput {
        const isMerge = (i: MergeInput) => Number(this.obj(i.flow.origin).$Type === MERGE);
        return [...inputs].sort(
            (a, b) => a.level - b.level || Number(b.happy) - Number(a.happy) || isMerge(a) - isMerge(b) || a.origin.y - b.origin.y
        )[0];
    }

    /** The main input's row, or for an unhappy main input the row below it. */
    private preferredY(id: string, main: MergeInput): number {
        return main.happy ? main.origin.y : main.origin.y + this.below(main.flow.origin) + this.gap(main.flow.origin) + this.above(id);
    }

    private mergeCandidates(id: string, inputs: MergeInput[], furtherRight = false): Point[] {
        const rightOf = (i: MergeInput) => i.origin.x + this.across(i.flow.origin, id);
        const rightOfAll = Math.max(...inputs.map(rightOf));
        const xs = new Set([rightOfAll, ...inputs.map(i => i.origin.x)]);
        // Right of only the inputs that must come from the left: an unhappy flow can instead drop straight in, with its
        // decision moved above the merge (see alignUnhappyInput), so it need not push the merge a decision arrow further.
        const fromLeft = inputs.filter(i => !isUnhappy(i.flow));
        if (fromLeft.length > 0 && fromLeft.length < inputs.length) xs.add(Math.max(...fromLeft.map(rightOf)));
        if (furtherRight) {
            // Past an object further right, for when every usual spot has a line running through something.
            for (const [n, q] of this.placed) {
                const x = q.x + this.across(n, id, this.arrowLength);
                if (x > rightOfAll) xs.add(x);
            }
        }
        // Every input must come from the left, from straight above or below, or be an unhappy flow from another row.
        const validXs = [...xs].filter(x =>
            inputs.every(i => rightOf(i) <= x + 0.5 || Math.abs(i.origin.x - x) <= 0.5 || (isUnhappy(i.flow) && i.origin.x < x))
        );

        const ys = new Set<number>();
        for (const input of inputs) {
            const o = input.flow.origin;
            ys.add(input.origin.y)
                .add(input.origin.y + this.below(o) + this.gap(o) + this.above(id))
                .add(input.origin.y - this.above(o) - this.gap(o) - this.below(id));
        }
        // Existing rows, and one arrow length below every object.
        for (const [n, q] of this.placed) ys.add(q.y).add(q.y + this.below(n) + this.arrowLength + this.above(id));
        const lowest = Math.max(...ys);
        for (let row = 1; row <= MAX_EXTRA_ROWS; row++) ys.add(lowest + row * this.arrowLength);

        return validXs.flatMap(x => [...ys].map(y => ({ x, y })));
    }

    private mergeCost(id: string, p: Point, inputs: MergeInput[]): number {
        const main = this.mainInput(inputs);
        const preferredY = this.preferredY(id, main);
        let cost = Math.abs(p.y - preferredY) * ROW_DRIFT_COST + (p.y < preferredY - this.tolerance ? ABOVE_COST : 0);
        if (main.happy && Math.abs(p.y - preferredY) > this.tolerance) cost += LEAVE_ROW_COST;
        const aligned = this.alignableInput(id, inputs, p);
        for (const input of inputs) {
            let origin = input.origin;
            // Moving the origin right lengthens the arrow into it; what follows the origin moves along. Only when that
            // works out (alignUnhappyInput does the same).
            const moved = input === aligned ? this.alignment(input, id, p) : undefined;
            if (moved) {
                cost += moved.dx;
                origin = { x: p.x, y: origin.y };
            }
            cost += this.lineCost(input.flow, input.flow.origin, origin, id, p, 0, moved);
        }
        for (const flow of this.graph.outgoing.get(id) ?? []) {
            const target = this.placed.get(flow.destination);
            // A line leaving the merge runs on the merge's row, so it needs the clearance of the merge itself.
            if (target) cost += this.lineCost(flow, id, p, flow.destination, target, this.obj(id).size.height);
        }
        return cost;
    }

    /** Length, bends and running through objects, for a flow (as thick as `thickness`) between two objects at the given positions. */
    private lineCost(
        flow: SequenceFlow,
        fromId: string,
        from: Point,
        toId: string,
        to: Point,
        thickness = 0,
        moved?: Moved,
        crossed?: { ids: string[]; exact: boolean; route?: Point[] }
    ): number {
        const [originSide, destinationSide] =
            connectionSides(flow, classify(flow, this.graph), from, to, this.tolerance) ?? [flow.originConnectionIndex, flow.destinationConnectionIndex];
        const a = attachPoint(this.obj(fromId), originSide, from);
        const b = attachPoint(this.obj(toId), destinationSide, to);
        const others = [...this.placed]
            .filter(([n]) => n !== fromId && n !== toId)
            .map(([n, q]): [string, Point] => (moved?.ids.has(n) ? [n, { x: q.x + moved.dx, y: q.y }] : [n, q]));
        let route: Point[];
        let margin: number;
        let flipCost = 0;
        // A U-turn that finds no clear way squeezes past objects; those count as run through, even in an exact check.
        let squeezed = false;
        if (originSide === destinationSide) {
            // A U-turn becomes one curve with slanted sides: check that curve, exactly as updateFlows will draw it, on
            // whichever side (under or over) it will take.
            const obstacles = others.map(([n, q]) => drawnRect(this.obj(n), q));
            const u = bestUTurn(this.obj(fromId), from, this.obj(toId), to, originSide, obstacles, this.arrowLength);
            route = cubicPoints(u.a, u.p1, u.p2, u.b);
            margin = this.arrowLength / 2;
            // Going around the other side (over instead of under) is a way out, not a preference.
            if (u.side !== originSide) flipCost = ABOVE_COST;
            squeezed = !u.clear;
        } else {
            route = routeBetween(a, originSide, b, destinationSide, this.arrowLength + 1);
            // A curve with bends cuts its corners (see bezierVectors): check the curve as Studio Pro will draw it.
            if (flow.line.$Type === "Microflows$BezierCurve" && route.length > 2) route = cubicPoints(a, ...curveControls(route), b);
            // Lines keep an arrow length of clearance from other objects, like objects in neighbouring rows do.
            margin = this.arrowLength + thickness / 2;
        }
        // Exact: only what the line really runs through, as the check reports it (no clearance, no labels).
        const exact = crossed?.exact ?? false;
        const hit = others.filter(([n, q]) => {
            const r = rectAt(this.obj(n), q);
            const around = { left: r.left - margin, right: r.right + margin, top: r.top - margin, bottom: r.bottom + margin };
            if (exact) return isFlowObject(this.obj(n)) && routeCrosses(route, squeezed ? around : r);
            const label = labelRect(this.obj(n), q);
            return (
                routeCrosses(route, around) ||
                (label !== undefined && routeCrosses(route, label))
            );
        });
        crossed?.ids.push(...hit.map(([n]) => n));
        if (crossed) crossed.route = route;
        const crosses = hit.length > 0;
        const dx = Math.abs(to.x - from.x);
        const dy = Math.abs(to.y - from.y);
        const straight = dx <= this.tolerance || dy <= this.tolerance;
        if (crosses) this.crossings++;
        return dx + dy + (straight ? 0 : BEND_COST) + (crosses ? CROSSING_COST : 0) + flipCost;
    }

    /** Whether a line into or out of a merge at `p` would run through something. */
    private mergeCrosses(id: string, p: Point, inputs: MergeInput[]): boolean {
        const before = this.crossings;
        this.mergeCost(id, p, inputs);
        return this.crossings > before;
    }

    /**
     * The unhappy input from another row that can be moved right to drop straight into a merge at `p`:
     * the rightmost one left of it, unless one already drops straight into it. Only an origin that is entered by
     * plain flows from the left on its own row can move: those arrows just get longer.
     */
    private alignableInput(id: string, inputs: MergeInput[], p: Point): MergeInput | undefined {
        const unhappy = inputs.filter(i => isUnhappy(i.flow) && Math.abs(i.origin.y - p.y) > 0.5);
        if (unhappy.some(i => Math.abs(i.origin.x - p.x) <= 0.5)) return undefined;
        return unhappy
            .filter(i => i.origin.x < p.x && this.canStretchInto(i.flow.origin) && !this.reachesOtherwise(i.flow, id))
            .sort((a, b) => b.origin.x - a.origin.x)[0];
    }

    /**
     * Whether the flow's origin also reaches the merge along another path, as in an if/else where the `true` branch
     * ends in the same merge: moving that origin right would drag the whole branch past the merge.
     */
    private reachesOtherwise(flow: SequenceFlow, mergeId: string): boolean {
        const seen = new Set([flow.origin]);
        const todo = (this.graph.outgoing.get(flow.origin) ?? []).filter(f => f !== flow).map(f => f.destination);
        while (todo.length > 0) {
            const id = todo.pop()!;
            if (id === mergeId) return true;
            if (seen.has(id) || !this.ids.has(id)) continue;
            seen.add(id);
            for (const f of this.graph.outgoing.get(id) ?? []) todo.push(f.destination);
        }
        return false;
    }

    private canStretchInto(id: string): boolean {
        const p = this.placed.get(id)!;
        const incoming = (this.graph.incoming.get(id) ?? []).filter(f => this.placed.has(f.origin));
        return (
            incoming.length > 0 &&
            incoming.every(f => {
                const q = this.placed.get(f.origin)!;
                return !isUnhappy(f) && !isCustomCase(f) && Math.abs(q.y - p.y) <= this.tolerance && q.x < p.x;
            })
        );
    }

    /**
     * Makes an unhappy flow from another row a straight vertical arrow into the merge, by moving its origin (and what
     * follows it, up to the merge) right until it is above or below the merge. That arrow into the origin gets longer.
     */
    private alignUnhappyInput(id: string, inputs: MergeInput[], p: Point) {
        const candidate = this.alignableInput(id, inputs, p);
        if (!candidate) return;
        const moved = this.alignment(candidate, id, p);
        if (!moved) return;
        for (const n of moved.ids) {
            const q = this.placed.get(n)!;
            this.placed.set(n, { x: q.x + moved.dx, y: q.y });
        }
    }

    /**
     * What moves, and how far, to put an unhappy input's origin straight above or below a merge at `p`; undefined when
     * that would run into something.
     */
    private alignment(input: MergeInput, mergeId: string, p: Point): Moved | undefined {
        const dx = p.x - input.origin.x;
        const ids = this.movingWith(input, mergeId);
        const placed = this.placed;
        this.placed = new Map([...placed].filter(([n]) => !ids.has(n)));
        const blocked = [...ids].some(n => {
            const q = placed.get(n)!;
            return this.collides(n, { x: q.x + dx, y: q.y });
        });
        this.placed = placed;
        return blocked ? undefined : { ids, dx };
    }

    /**
     * What moves right with an unhappy input's origin when it is aligned above or below the merge: the origin and what
     * follows it, up to the merge, as far as all their inputs move too (otherwise their offset to an input that stays
     * would grow).
     */
    private movingWith(input: MergeInput, mergeId: string): Set<string> {
        const afterMerge = this.reachableFrom(mergeId);
        const moving = new Set([...this.reachableFrom(input.flow.origin)].filter(n => !afterMerge.has(n) && this.placed.has(n)));
        for (let changed = true; changed; ) {
            changed = false;
            for (const n of moving) {
                const fixedInput = (this.graph.incoming.get(n) ?? []).some(f => this.placed.has(f.origin) && !moving.has(f.origin));
                if (n !== input.flow.origin && fixedInput) {
                    moving.delete(n);
                    changed = true;
                }
            }
        }
        return moving;
    }

    /** Flows into a merge, except flows that loop back from after it. */
    private mergeInputs(id: string): SequenceFlow[] {
        const downstream = this.reachableFrom(id);
        const incoming = (this.graph.incoming.get(id) ?? []).filter(f => this.ids.has(f.origin));
        const inputs = incoming.filter(f => !downstream.has(f.origin));
        // A merge that only gathers loop-backs (each from further along the flow) is placed from those.
        return inputs.length > 0 ? inputs : incoming;
    }

    private tryLayout(id: string, p: Point, level: number): boolean {
        // Retrying a whole chain at each candidate spot can multiply in long chains of decisions: cap the search.
        if (this.attemptsLeft-- <= 0) return false;
        const before = this.snapshot();
        if (this.layoutFrom(id, p, false, level)) return true;
        this.restore(before);
        return false;
    }

    /** Everything placing objects changes, to go back to when an attempt does not work out. */
    private snapshot() {
        return { placed: new Map(this.placed), levels: new Map(this.levels), pendingMerges: new Set(this.pendingMerges), forced: this.forcedPlacements };
    }

    private restore(before: ReturnType<Placer["snapshot"]>) {
        this.placed = before.placed;
        this.levels = before.levels;
        this.pendingMerges = before.pendingMerges;
        this.forcedPlacements = before.forced;
    }

    private reachableFrom(id: string): Set<string> {
        const seen = new Set([id]);
        const todo = [id];
        while (todo.length > 0) {
            for (const flow of this.graph.outgoing.get(todo.pop()!) ?? []) {
                if (this.ids.has(flow.destination) && !seen.has(flow.destination)) {
                    seen.add(flow.destination);
                    todo.push(flow.destination);
                }
            }
        }
        return seen;
    }

    /** The height at which an object stands one arrow length below every object placed so far, and their labels. */
    private belowEverything(id: string): number {
        let bottom = -Infinity;
        for (const [otherId, q] of this.placed) {
            bottom = Math.max(bottom, rectAt(this.obj(otherId), q).bottom, labelRect(this.obj(otherId), q)?.bottom ?? -Infinity);
        }
        return bottom + this.arrowLength + this.above(id);
    }

    /**
     * The first spot straight below `p` where the object no longer runs into anything (keeping an arrow length from
     * boxes and a small margin from labels), or undefined when `p` is free already or nothing is found within a few rows.
     */
    private belowObstacles(id: string, p: Point): number | undefined {
        let y = p.y;
        for (let attempt = 0; attempt <= MAX_EXTRA_ROWS; attempt++) {
            const box = rectAt(this.obj(id), { x: p.x, y });
            const ownLabel = labelRect(this.obj(id), { x: p.x, y });
            let clearY: number | undefined;
            for (const [otherId, q] of this.placed) {
                const other = rectAt(this.obj(otherId), q);
                const label = labelRect(this.obj(otherId), q);
                const hitsBox = distance(other, box) < this.requiredDistance(id, otherId, box, other) || (ownLabel !== undefined && tooClose(other, ownLabel));
                const hitsLabel = label !== undefined && (tooClose(label, box) || (ownLabel !== undefined && tooClose(label, ownLabel)));
                if (hitsBox) clearY = Math.max(clearY ?? -Infinity, other.bottom + this.arrowLength + this.above(id));
                if (hitsLabel) clearY = Math.max(clearY ?? -Infinity, label!.bottom + LABEL_MARGIN + this.above(id));
            }
            if (clearY === undefined) return y === p.y ? undefined : y;
            y = Math.max(clearY, y + 1);
        }
        return undefined;
    }

    /**
     * Objects overlap, or their boxes are closer than `minDistance` (by default one arrow length), or a variable name
     * label comes within a small margin of another object or label. Side by side (overlapping in height), objects that
     * are not connected only need a few pixels: no arrow runs between them.
     */
    private collides(id: string, p: Point, minDistance = this.arrowLength): boolean {
        const a = rectAt(this.obj(id), p);
        const aLabel = labelRect(this.obj(id), p);
        for (const [otherId, q] of this.placed) {
            const b = rectAt(this.obj(otherId), q);
            if (distance(a, b) < this.requiredDistance(id, otherId, a, b, minDistance) || (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)) return true;
            const bLabel = labelRect(this.obj(otherId), q);
            if (aLabel && (tooClose(aLabel, b) || (bLabel && tooClose(aLabel, bLabel)))) return true;
            if (bLabel && tooClose(bLabel, a)) return true;
        }
        return false;
    }

    /** How far apart two boxes must be: `minDistance`, or a few pixels for unconnected objects side by side. */
    private requiredDistance(id: string, otherId: string, a: Rect, b: Rect, minDistance = this.arrowLength): number {
        const sideBySide = a.top < b.bottom && b.top < a.bottom;
        if (!sideBySide || this.connected(id, otherId)) return minDistance;
        return Math.min(minDistance, SIDE_MARGIN);
    }

    private connected(id: string, otherId: string): boolean {
        return (this.graph.outgoing.get(id) ?? []).some(f => f.destination === otherId) || (this.graph.incoming.get(id) ?? []).some(f => f.origin === otherId);
    }

    private obj(id: string) {
        return this.graph.nodes.get(id)!.obj;
    }

    /**
     * Distance between the middles of two objects next to each other on a row, `leftId` on the left: half of each box
     * plus the gap after `leftId` (the arrow length), widened when their variable name labels would come too close.
     */
    private across(leftId: string, rightId: string, arrowLength = this.gap(leftId)): number {
        const a = this.obj(leftId);
        const b = this.obj(rightId);
        return a.size.width / 2 + rowGap(a, b, arrowLength) + b.size.width / 2;
    }

    /** Distance from an object's center to the right of what it shows: its box, or a wider variable name label. */
    private right(id: string) {
        return this.obj(id).size.width / 2 + labelOverflow(this.obj(id));
    }

    /** Distance from an object's center to its top edge. */
    private above(id: string) {
        return this.obj(id).size.height / 2;
    }

    /** Distance from an object's center to the bottom of what it shows: its box, or its variable name label. */
    private below(id: string) {
        return this.obj(id).size.height / 2 + labelHeight(this.obj(id), this.variableLabelGap);
    }
}

/** Sets connection sides that match the new positions and lets Studio Pro re-route the lines. */
function updateFlows(graph: Graph, settings: Settings, moved: Set<string>) {
    for (const flow of graph.flows) {
        const origin = graph.nodes.get(flow.origin)?.obj;
        const destination = graph.nodes.get(flow.destination)?.obj;
        // Enumeration/inheritance outcomes are drawn by the developer, including where they enter a merge; so are true
        // outcomes when fixing the happy path is switched off.
        if (!origin || !destination || isCustomCase(flow)) continue;
        // Decision outcomes kept in their drawn direction keep their sides; only their curve follows the new distance.
        const keptDirection = keepsDecisionOutcome(flow, settings) || keepsBranchDirection(flow, graph, settings);

        let changed = moved.has(flow.origin) || moved.has(flow.destination);
        const kind = classify(flow, graph);
        let sides = keptDirection ? undefined : connectionSides(flow, kind, origin.relativeMiddlePoint, destination.relativeMiddlePoint, settings.tolerance);
        if (sides && kind === "rejoin" && sides[0] !== sides[1] && flow.line.$Type === "Microflows$BezierCurve") {
            sides = aroundObstacles(origin, destination, sides, uTurnObstacles(graph, origin, destination), settings.arrowLength);
        }
        if (sides && kind === "rejoin" && sides[0] === BOTTOM && sides[1] === BOTTOM && flow.line.$Type === "Microflows$BezierCurve") {
            sides = straightBack(flow, graph, origin, destination, settings) ?? sides;
        }
        if (sides && (flow.originConnectionIndex !== sides[0] || flow.destinationConnectionIndex !== sides[1])) {
            flow.originConnectionIndex = sides[0];
            flow.destinationConnectionIndex = sides[1];
            changed = true;
        }
        // A U-turn's curve depends on everything between its ends, so it is shaped again even when its ends stay put,
        // and goes around the other side (over instead of under) when only that side is clear.
        const uTurn = flow.originConnectionIndex === flow.destinationConnectionIndex;
        if (uTurn && !keptDirection && flow.line.$Type === "Microflows$BezierCurve") {
            const best = bestUTurn(
                origin, origin.relativeMiddlePoint, destination, destination.relativeMiddlePoint, flow.originConnectionIndex,
                uTurnObstacles(graph, origin, destination), settings.arrowLength, otherLines(graph, flow)
            );
            if (best.side !== flow.originConnectionIndex) {
                flow.originConnectionIndex = best.side;
                flow.destinationConnectionIndex = best.side;
                changed = true;
            }
        }
        if (!changed && !(uTurn && flow.line.$Type === "Microflows$BezierCurve")) continue;
        if (flow.line.$Type === "Microflows$OrthogonalPath" && flow.line.segmentPositions.length > 0) {
            flow.line.segmentPositions = [];
        }
        if (flow.line.$Type === "Microflows$BezierCurve") {
            const [originVector, destinationVector] = bezierVectors(flow, origin, destination, settings, graph);
            const same = (x: Size, y: Size) => x.width === y.width && x.height === y.height;
            if (!same(flow.line.originControlVector, originVector)) flow.line.originControlVector = originVector;
            if (!same(flow.line.destinationControlVector, destinationVector)) flow.line.destinationControlVector = destinationVector;
        }
    }
}

/**
 * Control vectors that make Studio Pro's curve follow the route the layout planned around other objects (and loops):
 * both control points on the corner of an L, at the turns of an S, or below/above both ends of a U. A straight arrow
 * keeps Studio Pro's own short vectors. Control points are relative to the end they belong to.
 */
/**
 * A line into a merge that would run through, or right along, another object leaves from below (or above) instead and
 * curves around underneath (or over the top) into the merge from that side, when that way is clear.
 */
function aroundObstacles(origin: MfObject, destination: MfObject, sides: [number, number], obstacles: Rect[], arrowLength: number): [number, number] {
    const margin = arrowLength / 2;
    const inflated = obstacles.map(r => ({ left: r.left - margin, right: r.right + margin, top: r.top - margin, bottom: r.bottom + margin }));
    const a = attachPoint(origin, sides[0]);
    const b = attachPoint(destination, sides[1]);
    const route = routeBetween(a, sides[0], b, sides[1], arrowLength + 1);
    if (!inflated.some(r => routeCrosses(route, r))) return sides;
    for (const side of [BOTTOM, TOP]) {
        const u = bestUTurn(origin, origin.relativeMiddlePoint, destination, destination.relativeMiddlePoint, side, obstacles, arrowLength);
        if (u.clear) return [u.side, u.side];
    }
    return sides;
}

/**
 * A loop-back on the row of the merge it goes to (further left) runs straight into the merge's right side, instead of
 * a U-turn underneath, when that side is free (the merge leads on up or down) and nothing is in the way.
 */
function straightBack(flow: SequenceFlow, graph: Graph, origin: MfObject, destination: MfObject, settings: Settings): [number, number] | undefined {
    if (destination.$Type !== "Microflows$ExclusiveMerge") return undefined;
    if (Math.abs(origin.relativeMiddlePoint.y - destination.relativeMiddlePoint.y) > settings.tolerance) return undefined;
    const others = [...(graph.incoming.get(destination.$ID) ?? []), ...(graph.outgoing.get(destination.$ID) ?? [])].filter(f => f !== flow);
    if (others.some(f => (f.destination === destination.$ID ? f.destinationConnectionIndex : f.originConnectionIndex) === RIGHT)) return undefined;
    const margin = settings.arrowLength / 2;
    const route = [attachPoint(origin, LEFT), attachPoint(destination, RIGHT)];
    const blocked = uTurnObstacles(graph, origin, destination).some(r =>
        routeCrosses(route, { left: r.left - margin, right: r.right + margin, top: r.top - margin, bottom: r.bottom + margin })
    );
    return blocked ? undefined : [LEFT, RIGHT];
}

/** The lines of the other flows in the same container, except those sharing an end with this flow. */
function otherLines(graph: Graph, flow: SequenceFlow): Point[][] {
    const container = graph.nodes.get(flow.origin)!.container;
    const ends = [flow.origin, flow.destination];
    return graph.flows
        .filter(f => f !== flow && !ends.includes(f.origin) && !ends.includes(f.destination) && graph.nodes.get(f.origin)?.container === container)
        .flatMap(f => {
            const [origin, destination] = [graph.nodes.get(f.origin)?.obj, graph.nodes.get(f.destination)?.obj];
            if (!origin || !destination) return [];
            if (f.line.$Type !== "Microflows$BezierCurve") return [approximateRoute(f, origin, destination)];
            // A curve as Studio Pro draws it, from its control vectors.
            const a = attachPoint(origin, f.originConnectionIndex);
            const b = attachPoint(destination, f.destinationConnectionIndex);
            const { originControlVector: v, destinationControlVector: w } = f.line;
            return [cubicPoints(a, { x: a.x + v.width, y: a.y + v.height }, { x: b.x + w.width, y: b.y + w.height }, b)];
        });
}

/** What a U-turn between two objects must keep clear of: every other object (with its labels) in the same container. */
function uTurnObstacles(graph: Graph, origin: MfObject, destination: MfObject): Rect[] {
    const container = graph.nodes.get(origin.$ID)!.container;
    return [...graph.nodes.values()]
        .filter(n => n.container === container && n.obj !== origin && n.obj !== destination && isFlowObject(n.obj))
        .map(n => drawnRect(n.obj, n.obj.relativeMiddlePoint));
}

function bezierVectors(flow: SequenceFlow, origin: MfObject, destination: MfObject, settings: Settings, graph: Graph): [Size, Size] {
    const a = attachPoint(origin, flow.originConnectionIndex);
    const b = attachPoint(destination, flow.destinationConnectionIndex);
    const straight = Math.abs(a.x - b.x) <= settings.tolerance || Math.abs(a.y - b.y) <= settings.tolerance;
    if (straight && flow.originConnectionIndex !== flow.destinationConnectionIndex) {
        return [controlVector(origin, flow.originConnectionIndex), controlVector(destination, flow.destinationConnectionIndex)];
    }
    const vector = (from: Point, to: Point): Size => ({ width: Math.round(to.x - from.x), height: Math.round(to.y - from.y) });
    if (flow.originConnectionIndex === flow.destinationConnectionIndex) {
        // A U-turn passes below (or beside) everything between its ends.
        const u = uTurnCurve(a, b, flow.originConnectionIndex, uTurnObstacles(graph, origin, destination), settings.arrowLength);
        return [vector(a, u.p1), vector(b, u.p2)];
    }
    const [p1, p2] = curveControls(routeBetween(a, flow.originConnectionIndex, b, flow.destinationConnectionIndex));
    return [vector(a, p1), vector(b, p2)];
}

/** Points out of the side the line is attached to, so the curve leaves and enters perpendicular to that side. */
function controlVector(obj: MfObject, side: number): Size {
    const direction = SIDE_DIRECTIONS[side];
    const isActivity = obj.$Type === "Microflows$ActionActivity" || obj.$Type === "Microflows$LoopedActivity";
    const length = isActivity ? ACTIVITY_CONTROL_LENGTH : OTHER_CONTROL_LENGTH;
    return { width: direction.x * length, height: direction.y * length };
}

function connectionSides(flow: SequenceFlow, kind: string, o: Point, d: Point, tolerance: number): [number, number] | undefined {
    const dx = d.x - o.x;
    const dy = d.y - o.y;
    switch (kind) {
        case "happy":
            return [RIGHT, LEFT];
        case "unhappy":
            // A decision moved aside below its origin (see sidestepUpOutcomes) is entered from the left.
            if (dy > tolerance && dx > tolerance) return [BOTTOM, LEFT];
            return dy > 0 ? [BOTTOM, TOP] : [TOP, BOTTOM];
        case "rejoin":
            // Back to a merge further left: a U-turn under (or, coming from above, over) what is in between, entering the
            // merge on the same side. Which side is clear is decided with the curve (see bestUTurn).
            if (dx < -tolerance) return dy > tolerance ? [TOP, TOP] : [BOTTOM, BOTTOM];
            if (Math.abs(dx) <= tolerance) return dy > 0 ? [BOTTOM, TOP] : [TOP, BOTTOM];
            if (isUnhappy(flow)) {
                // Leaves downwards (or upwards) like an unhappy flow, then turns right into the merge's left side.
                const exit = dy < -tolerance ? TOP : BOTTOM;
                return [exit, Math.abs(dy) <= tolerance ? exit : LEFT];
            }
            if (Math.abs(dy) <= tolerance) return [RIGHT, LEFT];
            return [RIGHT, dy < 0 ? BOTTOM : TOP];
        default:
            return undefined;
    }
}
