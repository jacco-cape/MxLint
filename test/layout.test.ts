import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Microflows } from "@mendix/extensions-api";
import { bezierPoints, buildGraph, drawnRect, Point, rectAt, useLabels, useTextMeasurer } from "../src/core/graph";
import { fixLayout } from "../src/core/layout";
import { lintFlowDocument } from "../src/core/lint";
import { DEFAULT_SETTINGS } from "../src/core/settings";
import { FlowBuilder } from "./fixtures";

const settings = { ...DEFAULT_SETTINGS, arrowLength: 50, decisionArrowLength: 50, tolerance: 2, variableLabelGap: 20 };

function assertNoOverlaps(mf: Microflows.Microflow) {
    const nodes = [...buildGraph(mf).nodes.values()];
    for (const a of nodes) {
        for (const b of nodes) {
            if (a === b || a.container !== b.container) continue;
            const r = rectAt(a.obj, a.obj.relativeMiddlePoint);
            const s = rectAt(b.obj, b.obj.relativeMiddlePoint);
            const overlap = r.left < s.right && s.left < r.right && r.top < s.bottom && s.top < r.bottom;
            assert.ok(!overlap, `${a.obj.$ID} overlaps ${b.obj.$ID}`);
        }
    }
}

test("lays out a messy happy path left to right with 50px arrows", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const a1 = b.activity(400, 170);
    const a2 = b.activity(130, 300);
    const end = b.end(-50, 20);
    b.flow(start, a1, { origin: 2, destination: 0 });
    b.flow(a1, a2);
    b.flow(a2, end);
    const mf = b.build();

    const result = fixLayout(mf, settings);

    assert.deepEqual(lintFlowDocument(mf, settings), []);
    assert.deepEqual(start.relativeMiddlePoint, { x: 0, y: 0 }, "start event stays where it is");
    assert.deepEqual(a1.relativeMiddlePoint, { x: 120, y: 0 });
    assert.deepEqual(a2.relativeMiddlePoint, { x: 290, y: 0 });
    assert.deepEqual(end.relativeMiddlePoint, { x: 410, y: 0 });
    assert.equal(result.movedObjects, 3);
    assert.deepEqual(result.warnings, []);
    for (const flow of mf.flows) {
        assert.deepEqual((flow.line as Microflows.OrthogonalPath).segmentPositions, [], "stale routing is cleared");
    }
});

test("error handlers both go down, each short branch straight below its activity", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const a1 = b.activity(500, 500);
    const a2 = b.activity(900, 500);
    const end = b.end(1200, 500);
    const log1 = b.activity(10, 610); // drawn somewhere below the row
    const err1 = b.end(20, 620);
    const log2 = b.activity(30, 630);
    const err2 = b.end(40, 640);
    b.flow(start, a1);
    b.flow(a1, a2);
    b.flow(a2, end);
    const e1 = b.flow(a1, log1, { errorHandler: true });
    b.flow(log1, err1);
    const e2 = b.flow(a2, log2, { errorHandler: true });
    b.flow(log2, err2);
    const mf = b.build();

    const result = fixLayout(mf, settings);

    assertNoOverlaps(mf);
    assert.deepEqual(result.warnings, []);
    // Each short branch stands straight below its activity, so neither is in the other's way.
    const directions = [e1, e2].map(f => (f.originConnectionIndex === 2 ? "down" : "up"));
    assert.deepEqual(directions, ["down", "down"]);
    assert.equal(log1.relativeMiddlePoint.y, log2.relativeMiddlePoint.y);
    assert.equal(err1.relativeMiddlePoint.x, log1.relativeMiddlePoint.x);
    assert.equal(err2.relativeMiddlePoint.x, log2.relativeMiddlePoint.x);
    assert.deepEqual(lintFlowDocument(mf, settings), []);
});

test("false branch goes down and rejoins straight up into the merge", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const split = b.decision(100, 100);
    const merge = b.merge(200, 0);
    const a = b.activity(50, 300);
    const c = b.activity(60, 400);
    const end = b.end(300, 0);
    b.flow(start, split);
    b.flow(split, merge, { caseValue: "true" });
    const falseFlow = b.flow(split, a, { caseValue: "false" });
    b.flow(a, c);
    const rejoin = b.flow(c, merge);
    b.flow(merge, end);
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(lintFlowDocument(mf, settings), []);
    assertNoOverlaps(mf);
    assert.equal(a.relativeMiddlePoint.x, split.relativeMiddlePoint.x, "branch starts straight below the decision");
    assert.ok(a.relativeMiddlePoint.y > split.relativeMiddlePoint.y);
    assert.deepEqual([falseFlow.originConnectionIndex, falseFlow.destinationConnectionIndex], [2, 0]);
    assert.equal(merge.relativeMiddlePoint.x, c.relativeMiddlePoint.x, "merge is straight above the branch's last object");
    assert.equal(merge.relativeMiddlePoint.y, split.relativeMiddlePoint.y, "and stays on the main row");
    assert.deepEqual([rejoin.originConnectionIndex, rejoin.destinationConnectionIndex], [0, 2], "rejoins straight up");
    assert.equal(end.relativeMiddlePoint.x - 10 - (merge.relativeMiddlePoint.x + 20), 50);
});

test("enumeration outcomes keep their offset from the decision", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const split = b.decision(500, 500);
    const red = b.activity(700, 400); // offset (200, -100)
    b.flow(start, split);
    b.flow(split, red, { caseValue: "Red", origin: 0, destination: 3 });
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(split.relativeMiddlePoint, { x: 90, y: 0 });
    assert.deepEqual(red.relativeMiddlePoint, { x: 290, y: -100 });
});

test("loop contents are laid out and the loop is sized tightly around them", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const loop = b.loop(300, 0, 500, 300);
    const inner = loop.objectCollection.objects;
    const i1 = b.activity(100, 200, inner);
    const i2 = b.activity(400, 370, inner);
    const end = b.end(1000, 50);
    b.flow(start, loop);
    b.flow(i1, i2);
    b.flow(loop, end);
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(lintFlowDocument(mf, settings), []);
    // Iterator label "IteratorOrder" (13 x 7 = 91px wide) centered on the icon at x 45: the zone ends at 90.5.
    // Contents go beside it (8px margin) with 20px padding: i1 left 98.5, i2 right 98.5 + 290, top 20.
    assert.deepEqual(i1.relativeMiddlePoint, { x: 159, y: 50 });
    assert.deepEqual(i2.relativeMiddlePoint, { x: 329, y: 50 });
    assert.deepEqual(loop.size, { width: 409, height: 100 });
    assert.deepEqual(loop.relativeMiddlePoint, { x: Math.round(10 + 50 + 409 / 2), y: 0 });
});

test("bezier control vectors follow the new connection sides", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const act = b.activity(500, 0);
    const errorEnd = b.end(800, 0); // drawn to the right of the activity
    const happy = b.flow(start, act, { bezier: true });
    const error = b.flow(act, errorEnd, { errorHandler: true, bezier: true });
    const mf = b.build();

    fixLayout(mf, settings);

    // Error end is placed straight below: activity bottom 30, gap 50, end top 80.
    assert.deepEqual([error.originConnectionIndex, error.destinationConnectionIndex], [2, 0]);
    const errorLine = error.line as Microflows.BezierCurve;
    // Same lengths Studio Pro uses: 30 at activities, 15 at events, decisions and merges.
    assert.deepEqual(errorLine.originControlVector, { width: 0, height: 30 }, "leaves the bottom going down");
    assert.deepEqual(errorLine.destinationControlVector, { width: 0, height: -15 }, "enters the top from above");
    const happyLine = happy.line as Microflows.BezierCurve;
    assert.deepEqual(happyLine.originControlVector, { width: 15, height: 0 });
    assert.deepEqual(happyLine.destinationControlVector, { width: -30, height: 0 });
});

test("merge fed only by unhappy and enum flows goes straight below the nearest false flow", () => {
    // Shape of a real flow: two decisions whose `false` flows, an enum outcome and a nested decision's `false`
    // all end in one merge.
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const found = b.decision(100, 0);
    const deviceType = b.decision(300, 0);
    const page = b.activity(500, 0);
    const notUse = b.decision(300, 120);
    const merge = b.merge(300, 250);
    const after = b.activity(500, 250);
    const end = b.end(700, 250);
    b.flow(start, found);
    b.flow(found, deviceType, { caseValue: "true" });
    b.flow(found, merge, { caseValue: "false", origin: 2, destination: 3 });
    b.flow(deviceType, page, { caseValue: "OPERATOR" });
    b.flow(deviceType, notUse, { caseValue: "TAKTCLOCK", origin: 2, destination: 0 });
    const empty = b.flow(deviceType, merge, { caseValue: "(empty)", origin: 2, destination: 3, bezier: true });
    const emptyLine = JSON.stringify(empty.line);
    const notUseFalse = b.flow(notUse, merge, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(merge, after);
    b.flow(after, end);
    const mf = b.build();

    const result = fixLayout(mf, settings);

    assert.deepEqual(result.warnings, []);
    assert.deepEqual(lintFlowDocument(mf, settings), []);
    assertNoOverlaps(mf);
    assert.equal(merge.relativeMiddlePoint.x, notUse.relativeMiddlePoint.x, "straight below the nested decision");
    assert.equal(merge.relativeMiddlePoint.y - 20 - (notUse.relativeMiddlePoint.y + 30), 50, "with one arrow length in between");
    assert.deepEqual([notUseFalse.originConnectionIndex, notUseFalse.destinationConnectionIndex], [2, 0]);
    assert.deepEqual([empty.originConnectionIndex, empty.destinationConnectionIndex], [2, 3], "enum outcome keeps its sides");
    assert.equal(JSON.stringify(empty.line), emptyLine, "and its curve");
});

test("a merge joins the error path's row and its false flow is straightened by pushing the decision right", () => {
    // Shape of a real flow: an activity's error path rejoins after the next decision, whose `false` flow joins too,
    // and an earlier merge collecting `false` flows continues into the same merge.
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const check = b.decision(100, 0);
    const call = b.activity(300, 0);
    const success = b.decision(500, 0);
    const done = b.activity(700, 0);
    const end = b.end(900, 0);
    const log = b.activity(300, 100);
    const cleanup = b.activity(300, 200);
    const errorMerge = b.merge(500, 100);
    const notify = b.activity(700, 100);
    const errorEnd = b.end(900, 100);
    const checkMerge = b.merge(100, 300);
    b.flow(start, check);
    b.flow(check, call, { caseValue: "true" });
    b.flow(check, checkMerge, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(call, success);
    b.flow(call, log, { errorHandler: true, origin: 2, destination: 0 });
    b.flow(log, cleanup, { origin: 2, destination: 0 });
    b.flow(cleanup, errorMerge);
    b.flow(success, done, { caseValue: "true" });
    const successFalse = b.flow(success, errorMerge, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(done, end);
    b.flow(checkMerge, errorMerge);
    b.flow(errorMerge, notify);
    b.flow(notify, errorEnd);
    const mf = b.build();

    const result = fixLayout(mf, settings);

    assert.deepEqual(result.warnings, []);
    assert.deepEqual(lintFlowDocument(mf, settings), []);
    assertNoOverlaps(mf);
    assert.equal(log.relativeMiddlePoint.x, call.relativeMiddlePoint.x, "error path starts below the activity");
    assert.equal(cleanup.relativeMiddlePoint.y, log.relativeMiddlePoint.y, "and continues to the right");
    assert.equal(errorMerge.relativeMiddlePoint.y, cleanup.relativeMiddlePoint.y, "merge joins the error path's row");
    assert.equal(errorMerge.relativeMiddlePoint.x, success.relativeMiddlePoint.x, "straight below the decision");
    assert.deepEqual([successFalse.originConnectionIndex, successFalse.destinationConnectionIndex], [2, 0]);
    assert.ok(checkMerge.relativeMiddlePoint.y - 20 >= log.relativeMiddlePoint.y + 30 + 50, "earlier merge drops below the error path");
});

test("merges in a nested false branch line up like a hand-drawn layout", () => {
    // Shape of a real flow: the second decision's `false` branch runs through a third decision whose `true` rejoins
    // the main row and whose `false` sinks to a bottom row, where it meets the first decision's `false`.
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const pending = b.decision(100, 0);
    const disable = b.decision(250, 0);
    const mainMerge = b.merge(450, 0);
    const update = b.activity(600, 0);
    const endMerge = b.merge(750, 0);
    const end = b.end(850, 0);
    const check = b.activity(250, 100);
    const producing = b.decision(450, 100);
    const message = b.activity(450, 200);
    const messageMerge = b.merge(450, 300);
    const pendingMerge = b.merge(100, 300);
    b.flow(start, pending);
    b.flow(pending, disable, { caseValue: "true" });
    b.flow(pending, pendingMerge, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(disable, mainMerge, { caseValue: "true" });
    b.flow(disable, check, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(check, producing);
    const producingTrue = b.flow(producing, mainMerge, { caseValue: "true", origin: 0, destination: 2 });
    b.flow(producing, message, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(message, messageMerge, { origin: 2, destination: 0 });
    b.flow(pendingMerge, messageMerge);
    b.flow(messageMerge, endMerge, { origin: 1, destination: 2 });
    b.flow(mainMerge, update);
    b.flow(update, endMerge);
    b.flow(endMerge, end);
    const mf = b.build();

    const result = fixLayout(mf, settings);

    assert.deepEqual(result.warnings, []);
    assert.deepEqual(lintFlowDocument(mf, settings), []);
    assertNoOverlaps(mf);
    assert.equal(mainMerge.relativeMiddlePoint.y, start.relativeMiddlePoint.y, "main merge stays on the main row");
    assert.equal(mainMerge.relativeMiddlePoint.x, producing.relativeMiddlePoint.x, "straight above the nested decision");
    assert.deepEqual([producingTrue.originConnectionIndex, producingTrue.destinationConnectionIndex], [0, 2]);
    assert.equal(endMerge.relativeMiddlePoint.y, start.relativeMiddlePoint.y, "end merge stays on the main row");
    assert.equal(pendingMerge.relativeMiddlePoint.x, pending.relativeMiddlePoint.x, "first false drops straight down");
    assert.equal(messageMerge.relativeMiddlePoint.x, message.relativeMiddlePoint.x, "message drops straight into its merge");
    assert.equal(pendingMerge.relativeMiddlePoint.y, messageMerge.relativeMiddlePoint.y, "bottom merges share a row");
    assert.ok(pendingMerge.relativeMiddlePoint.y > message.relativeMiddlePoint.y, "below the message");
});

test("a short false branch ends straight below its one object", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const split = b.decision(200, 0);
    const next = b.activity(400, 0);
    const end = b.end(600, 0);
    const message = b.activity(300, 200);
    const messageEnd = b.end(500, 200); // drawn to the right
    b.flow(start, split);
    b.flow(split, next, { caseValue: "true" });
    b.flow(next, end);
    b.flow(split, message, { caseValue: "false", origin: 2, destination: 0 });
    const last = b.flow(message, messageEnd);
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(lintFlowDocument(mf, settings), []);
    assert.equal(message.relativeMiddlePoint.x, split.relativeMiddlePoint.x);
    assert.equal(messageEnd.relativeMiddlePoint.x, message.relativeMiddlePoint.x, "end event straight below");
    assert.equal(messageEnd.relativeMiddlePoint.y - 10 - (message.relativeMiddlePoint.y + 30), 50);
    assert.deepEqual([last.originConnectionIndex, last.destinationConnectionIndex], [2, 0]);
});

test("branches below an activity's variable name leave room for the label", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const retrieve = b.retrieve(200, 0);
    const plain = b.activity(400, 0);
    const end = b.end(600, 0);
    const retrieveError = b.end(200, 50);
    const plainError = b.end(400, 50);
    b.flow(start, retrieve);
    b.flow(retrieve, plain);
    b.flow(plain, end);
    b.flow(retrieve, retrieveError, { errorHandler: true, origin: 2, destination: 0 });
    b.flow(plain, plainError, { errorHandler: true, origin: 2, destination: 0 });
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(lintFlowDocument(mf, settings), []);
    const gapBelow = (activity: { relativeMiddlePoint: { y: number } }, event: { relativeMiddlePoint: { y: number } }) =>
        event.relativeMiddlePoint.y - 10 - (activity.relativeMiddlePoint.y + 30);
    assert.equal(gapBelow(plain, plainError), 50, "plain activity: one arrow length");
    assert.equal(gapBelow(retrieve, retrieveError), 70, "retrieve: one arrow length below its 20px label");
});

test("long variable names lengthen an arrow only as far as needed to keep them apart", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const retrieve = b.retrieve(200, 0);
    (retrieve.action as unknown as { outputVariableName: string }).outputVariableName = "NewDH_PurchaseOrderPackage"; // 26 chars ~ 182px > 120
    const next = b.retrieve(400, 0);
    (next.action as unknown as { outputVariableName: string }).outputVariableName = "OldDH_PurchaseOrderPackage";
    const short = b.retrieve(600, 0); // "Device" fits inside its box
    const end = b.end(800, 0);
    b.flow(start, retrieve);
    b.flow(retrieve, next);
    b.flow(next, short);
    b.flow(short, end);
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(lintFlowDocument(mf, settings), []);
    const overflow = (26 * 7 - 120) / 2; // 31px on each side, with the default text estimate
    const gap = (a: { relativeMiddlePoint: { x: number } }, aw: number, z: { relativeMiddlePoint: { x: number } }, zw: number) =>
        z.relativeMiddlePoint.x - zw / 2 - (a.relativeMiddlePoint.x + aw / 2);
    assert.equal(gap(start, 20, retrieve, 120), 50, "no label to keep clear of: plain arrow");
    assert.equal(gap(retrieve, 120, next, 120), 2 * overflow + 8, "two long names: 8px between them");
    assert.equal(gap(next, 120, short, 120), 50, "one long name, sticking out less than the arrow: plain arrow");
    assert.equal(gap(short, 120, end, 20), 50);
});

test("annotations attached to an object move along with it", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const act = b.activity(400, 300);
    const end = b.end(700, 300);
    const note = b.annotation(400, 200); // 100 above the activity
    const loose = b.annotation(-300, -300);
    b.flow(start, act);
    b.flow(act, end);
    b.annotationFlow(note, act);
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(note.relativeMiddlePoint, { x: act.relativeMiddlePoint.x, y: act.relativeMiddlePoint.y - 100 });
    assert.deepEqual(loose.relativeMiddlePoint, { x: -300, y: -300 }, "free annotations stay");
});

test("an end event's return value label keeps clear of the label before it", () => {
    // Shape of FOC_DH_PurchaseOrderPackage: create an object, then return it.
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const create = b.retrieve(200, 0);
    (create.action as unknown as { outputVariableName: string }).outputVariableName = "NewDH_PurchaseOrderPackage";
    const end = b.end(400, 0);
    Object.assign(end, { returnValue: "$NewDH_PurchaseOrderPackage" });
    b.flow(start, create);
    b.flow(create, end);
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(lintFlowDocument(mf, settings), []);
    // Estimated label widths: 26 * 7 = 182 under the activity, 27 * 7 = 189 under the end event.
    const createLabelRight = create.relativeMiddlePoint.x + 182 / 2;
    const endLabelLeft = end.relativeMiddlePoint.x - 189 / 2;
    assert.ok(Math.abs(endLabelLeft - createLabelRight - 8) <= 1, "labels just clear of each other (positions are rounded)");
});

test("a loop drawn far too large shrinks to fit its contents", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const loop = b.loop(600, 0, 1200, 600);
    const inner = loop.objectCollection.objects;
    const only = b.activity(600, 300, inner);
    const end = b.end(1400, 0);
    b.flow(start, loop);
    b.flow(loop, end);
    const mf = b.build();

    fixLayout(mf, settings);

    assert.ok(only);
    assert.ok(loop.size.width < 300 && loop.size.height < 120, JSON.stringify(loop.size));
    assert.deepEqual(lintFlowDocument(mf, settings), []);
});

test("an if/else whose branches meet in a merge is not stretched apart", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const isNew = b.decision(150, 0);
    const a1 = b.activity(300, 0);
    const a2 = b.activity(450, 0);
    const a3 = b.activity(600, 0);
    const merge = b.merge(750, 0);
    const after = b.activity(900, 0);
    const end = b.end(1050, 0);
    b.flow(start, isNew);
    b.flow(isNew, a1, { caseValue: "true" });
    b.flow(a1, a2);
    b.flow(a2, a3);
    b.flow(a3, merge);
    b.flow(isNew, merge, { caseValue: "false", origin: 2, destination: 2 });
    b.flow(merge, after);
    b.flow(after, end);
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(lintFlowDocument(mf, settings), []);
    assertNoOverlaps(mf);
    const order = [start, isNew, a1, a2, a3, merge, after, end].map(o => o.relativeMiddlePoint.x);
    assert.deepEqual(order, [...order].sort((x, y) => x - y), "everything stays in order from left to right");
    assert.equal(isNew.relativeMiddlePoint.x, 90, "the decision keeps a plain arrow from the start");
    assert.equal(merge.relativeMiddlePoint.y, 0, "the merge stays on the main row after the true branch");
});

test("arrows leaving a decision are longer than arrows leaving an action", () => {
    const mixed = { ...settings, arrowLength: 20, decisionArrowLength: 36 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const act = b.activity(200, 0);
    const split = b.decision(400, 0);
    const next = b.activity(600, 0);
    const end = b.end(800, 0);
    const falseEnd = b.end(400, 200);
    const error = b.end(200, 200);
    b.flow(start, act);
    b.flow(act, split);
    b.flow(split, next, { caseValue: "true" });
    b.flow(next, end);
    b.flow(split, falseEnd, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(act, error, { errorHandler: true, origin: 2, destination: 0 });
    const mf = b.build();

    fixLayout(mf, mixed);

    assert.deepEqual(lintFlowDocument(mf, mixed), []);
    const right = (o: { relativeMiddlePoint: { x: number } }, w: number) => o.relativeMiddlePoint.x + w / 2;
    const left = (o: { relativeMiddlePoint: { x: number } }, w: number) => o.relativeMiddlePoint.x - w / 2;
    assert.equal(left(act, 120) - right(start, 20), 20, "start event -> action");
    assert.equal(left(split, 60) - right(act, 120), 20, "action -> decision");
    assert.equal(left(next, 120) - right(split, 60), 36, "decision -> action");
    assert.equal(left(end, 20) - right(next, 120), 20, "action -> end");
    assert.equal(falseEnd.relativeMiddlePoint.y - 10 - 30, 36, "false outcome down");
    assert.equal(error.relativeMiddlePoint.y - 10 - 30, 20, "error handler down from an action");
});

test("curved arrows follow the planned route instead of cutting across", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const split = b.decision(100, 0);
    const a1 = b.activity(250, 0);
    const merge = b.merge(400, 0);
    const end = b.end(500, 0);
    const log = b.activity(100, 150);
    const log2 = b.activity(250, 150);
    const log3 = b.activity(400, 150);
    b.flow(start, split, { bezier: true });
    b.flow(split, a1, { caseValue: "true", bezier: true });
    b.flow(a1, merge, { bezier: true });
    b.flow(split, log, { caseValue: "false", origin: 2, destination: 0, bezier: true });
    b.flow(log, log2, { bezier: true });
    b.flow(log2, log3, { bezier: true });
    const rejoin = b.flow(log3, merge, { bezier: true });
    b.flow(merge, end, { bezier: true });
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(lintFlowDocument(mf, settings), []);
    const line = rejoin.line as Microflows.BezierCurve;
    if (rejoin.originConnectionIndex === 1) {
        // Leaves log3's right side and enters the merge from below: both control points on the corner under the merge.
        const from = { x: log3.relativeMiddlePoint.x + 60, y: log3.relativeMiddlePoint.y };
        const to = { x: merge.relativeMiddlePoint.x, y: merge.relativeMiddlePoint.y + 20 };
        assert.deepEqual(line.originControlVector, { width: Math.round(to.x - from.x), height: 0 });
        assert.deepEqual(line.destinationControlVector, { width: 0, height: Math.round(from.y - to.y) });
    } else {
        // The merge ended up straight above log3: a plain vertical arrow with Studio Pro's own short vectors.
        assert.deepEqual(line.originControlVector, { width: 0, height: -30 });
        assert.deepEqual(line.destinationControlVector, { width: 0, height: 15 });
    }
});

test("a branch that rejoins after a tall loop runs below the loop, not through it", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const split = b.decision(100, 0);
    const loop = b.loop(400, 0, 300, 260); // reaches 130 below the row
    const inner = b.activity(100, 130, loop.objectCollection.objects);
    const merge = b.merge(700, 0);
    const end = b.end(800, 0);
    const branch = b.activity(100, 150);
    b.flow(start, split, { bezier: true });
    b.flow(split, loop, { caseValue: "true", bezier: true });
    b.flow(loop, merge, { bezier: true });
    b.flow(split, branch, { caseValue: "false", origin: 2, destination: 0, bezier: true });
    const rejoin = b.flow(branch, merge, { bezier: true });
    b.flow(merge, end, { bezier: true });
    const mf = b.build();

    fixLayout(mf, settings);

    assert.ok(inner);
    const messages = lintFlowDocument(mf, settings).map(v => v.message);
    assert.ok(!messages.some(m => m.includes("runs through")), messages.join("; "));
    const loopBottom = loop.relativeMiddlePoint.y + loop.size.height / 2;
    assert.ok(branch.relativeMiddlePoint.y >= loopBottom + 50, "branch row an arrow length below the loop");
    assert.deepEqual([rejoin.originConnectionIndex, rejoin.destinationConnectionIndex], [1, 2], "right along the row, then up");
});

test("a variable label at the bottom of a loop keeps the padding to the loop's border", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const loop = b.loop(300, 0, 600, 400);
    const retrieve = b.retrieve(300, 200, loop.objectCollection.objects); // shows "Device" underneath
    const end = b.end(800, 0);
    b.flow(start, loop);
    b.flow(loop, end);
    const mf = b.build();

    fixLayout(mf, settings);

    // The drawn label: 7px gap, 21px name line (no type known here) below the activity, then the 20px loop padding.
    const labelBottom = retrieve.relativeMiddlePoint.y + 30 + 7 + 21;
    assert.equal(loop.size.height - labelBottom, 20);
});

test("annotations inside a loop stay within its border, unless that setting is off", () => {
    const build = () => {
        const b = new FlowBuilder();
        const start = b.start(0, 0);
        const loop = b.loop(400, 0, 600, 400);
        const inner = loop.objectCollection.objects;
        const act = b.activity(150, 100, inner);
        const note = b.annotation(150, 300, inner); // free annotation well below the activity
        const end = b.end(900, 0);
        b.flow(start, loop);
        b.flow(loop, end);
        return { mf: b.build(), loop, act, note };
    };

    const kept = build();
    fixLayout(kept.mf, { ...settings, keepAnnotationsInLoops: true });
    const noteBottom = kept.note.relativeMiddlePoint.y + 25;
    assert.equal(kept.loop.size.height - noteBottom, 20, "loop grows to hold the annotation, with padding");
    assert.equal(kept.note.relativeMiddlePoint.y - kept.act.relativeMiddlePoint.y, 200, "annotation keeps its offset to the contents");

    const loose = build();
    fixLayout(loose.mf, { ...settings, keepAnnotationsInLoops: false });
    assert.ok(loose.loop.size.height < kept.loop.size.height, "without the setting the loop only fits its activities");
});

test("a false branch goes further down rather than up when only a neighbour's label is in the way", () => {
    // Shape of DSS_ProducedElementCount: a retrieve with a wide two-line label right before the decision.
    const mixed = { ...settings, arrowLength: 20, decisionArrowLength: 36 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const retrieve = b.retrieve(150, 0);
    const split = b.decision(300, 0);
    const next = b.activity(450, 0);
    const end = b.end(600, 0);
    const create = b.activity(300, 120);
    const createEnd = b.end(300, 250);
    b.flow(start, retrieve);
    b.flow(retrieve, split);
    b.flow(split, next, { caseValue: "true" });
    b.flow(next, end);
    const falseFlow = b.flow(split, create, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(create, createEnd, { origin: 2, destination: 0 });
    const mf = b.build();

    useLabels(obj => (obj === retrieve ? { name: "ProducedElementCountList", type: "List of ProducedElementCount" } : undefined));
    try {
        fixLayout(mf, mixed);
    } finally {
        useLabels();
    }

    assert.deepEqual([falseFlow.originConnectionIndex, falseFlow.destinationConnectionIndex], [2, 0], "the false flow goes down");
    assert.ok(create.relativeMiddlePoint.y > split.relativeMiddlePoint.y);
    assertNoOverlaps(mf);
});

test("a U-shaped false flow passes below an error branch instead of crossing it", () => {
    // Shape from a screenshot: the false outcome rejoins the merge after the true path from below (bottom to bottom),
    // while the activity on the true path has an error handler going down to a log message.
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const split = b.decision(100, 0);
    const call = b.activity(300, 0);
    const merge = b.merge(500, 0);
    const end = b.end(600, 0);
    const log = b.activity(300, 120);
    const errorEnd = b.end(450, 120);
    b.flow(start, split, { bezier: true });
    b.flow(split, call, { caseValue: "true", bezier: true });
    b.flow(call, merge, { bezier: true });
    b.flow(call, log, { errorHandler: true, origin: 2, destination: 0, bezier: true });
    b.flow(log, errorEnd, { bezier: true });
    const falseFlow = b.flow(split, merge, { caseValue: "false", origin: 2, destination: 2, bezier: true });
    b.flow(merge, end, { bezier: true });
    const mf = b.build();

    fixLayout(mf, settings);

    const messages = lintFlowDocument(mf, settings).map(v => v.message);
    assert.ok(!messages.some(m => m.includes("runs through")), messages.join("; "));
    const graph = buildGraph(mf);
    const curve = bezierPoints(falseFlow, graph.nodes.get(falseFlow.origin)!.obj, graph.nodes.get(falseFlow.destination)!.obj);
    const logBottom = log.relativeMiddlePoint.y + 30;
    const underLog = curve.filter(p => Math.abs(p.x - log.relativeMiddlePoint.x) <= 60);
    assert.ok(underLog.length > 0 && underLog.every(p => p.y > logBottom), "the curve passes below the log message, not between it and its activity");
});

test("with fixing the happy path off, a decision's false outcome keeps the sides it was drawn with", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const split = b.decision(100, 0);
    const call = b.activity(300, 0);
    const merge = b.merge(500, 0);
    const end = b.end(600, 0);
    const log = b.activity(300, 120);
    const errorEnd = b.end(450, 120);
    b.flow(start, split, { bezier: true });
    b.flow(split, call, { caseValue: "true", bezier: true });
    b.flow(call, merge, { bezier: true });
    const error = b.flow(call, log, { errorHandler: true, origin: 2, destination: 0, bezier: true });
    b.flow(log, errorEnd, { bezier: true });
    const falseFlow = b.flow(split, merge, { caseValue: "false", origin: 2, destination: 2, bezier: true });
    const falseLine = JSON.stringify(falseFlow.line);
    b.flow(merge, end, { bezier: true });
    const mf = b.build();

    fixLayout(mf, { ...settings, fixHappyPath: false });

    assert.ok(falseLine);
    assert.deepEqual([falseFlow.originConnectionIndex, falseFlow.destinationConnectionIndex], [2, 2], "the sides it was drawn with");
    assert.deepEqual([error.originConnectionIndex, error.destinationConnectionIndex], [2, 0], "an error handler (not a decision) is still tidied");
});
test("a branch drawn upward goes down when there is room, but stays up rather than taking a long detour", () => {
    const build = () => {
        // Two decisions close together; the second one's false branch takes the space below the first one.
        const b = new FlowBuilder();
        const start = b.start(0, 0);
        const first = b.decision(150, 0);
        const second = b.decision(260, 0);
        const end = b.end(400, 0);
        const firstBranch = b.activity(150, -200); // drawn above the row
        const firstEnd = b.end(300, -200);
        const secondBranch = b.activity(260, 200);
        const secondEnd = b.end(400, 200);
        b.flow(start, first);
        b.flow(first, second, { caseValue: "true" });
        b.flow(second, end, { caseValue: "true" });
        const up = b.flow(first, firstBranch, { caseValue: "false", origin: 0, destination: 2 });
        b.flow(firstBranch, firstEnd);
        b.flow(second, secondBranch, { caseValue: "false", origin: 2, destination: 0 });
        b.flow(secondBranch, secondEnd);
        return { mf: b.build(), up, first, firstBranch };
    };
    const shortArrows = { ...settings, shortBranchActions: 0 };

    const crowded = build();
    fixLayout(crowded.mf, shortArrows);
    assert.deepEqual([crowded.up.originConnectionIndex, crowded.up.destinationConnectionIndex], [0, 2], "below is taken: it stays up");
    assert.equal(crowded.first.relativeMiddlePoint.y - 30 - (crowded.firstBranch.relativeMiddlePoint.y + 30), 50);

    // On its own, the same upward branch has room below and goes down.
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const split = b.decision(150, 0);
    const next = b.end(300, 0);
    const branch = b.activity(150, -200);
    const branchEnd = b.end(300, -200);
    b.flow(start, split);
    b.flow(split, next, { caseValue: "true" });
    const flow = b.flow(split, branch, { caseValue: "false", origin: 0, destination: 2 });
    b.flow(branch, branchEnd);
    fixLayout(b.build(), shortArrows);
    assert.deepEqual([flow.originConnectionIndex, flow.destinationConnectionIndex], [2, 0], "room below: it goes down");
});
test("with fixing the happy path off, a decision's true outcome keeps its drawn direction at the arrow length", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const act = b.activity(300, 40); // messy, still gets laid out
    const split = b.decision(520, -10);
    const yes = b.activity(600, 150); // the developer drew the true outcome down-right of the decision
    const end = b.end(800, 150);
    const fail = b.end(900, 400);
    b.flow(start, act);
    b.flow(act, split);
    const trueFlow = b.flow(split, yes, { caseValue: "true", origin: 2, destination: 3, bezier: true });
    const trueLine = JSON.stringify(trueFlow.line);
    b.flow(yes, end);
    b.flow(split, fail, { caseValue: "false", origin: 0, destination: 3 });
    const mf = b.build();

    fixLayout(mf, { ...settings, fixHappyPath: false });

    assert.deepEqual(act.relativeMiddlePoint, { x: 120, y: 0 }, "an action is still laid out on the row");
    assert.equal(split.relativeMiddlePoint.y, 0, "so is the decision");
    // Drawn leaving the decision's bottom: straight below it, one (decision) arrow length away.
    assert.equal(yes.relativeMiddlePoint.x, split.relativeMiddlePoint.x);
    assert.equal(yes.relativeMiddlePoint.y - 30 - (split.relativeMiddlePoint.y + 30), 50);
    assert.deepEqual([trueFlow.originConnectionIndex, trueFlow.destinationConnectionIndex], [2, 3], "the arrow keeps its sides");
    assert.ok(trueLine);
    assert.equal(end.relativeMiddlePoint.y, yes.relativeMiddlePoint.y, "what follows the true outcome continues to the right of it");

    const on = new FlowBuilder();
    const s2 = on.start(0, 0);
    const d2 = on.decision(200, 0);
    const y2 = on.activity(300, 150);
    on.flow(s2, d2);
    on.flow(d2, y2, { caseValue: "true", origin: 2, destination: 3 });
    fixLayout(on.build(), settings);
    assert.equal(y2.relativeMiddlePoint.y, 0, "with the setting on, the true outcome is put in line");
});

test("a short false branch stands straight below its decision, end event included", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const split = b.decision(200, 0);
    const next = b.activity(400, 0);
    const end = b.end(600, 0);
    const a1 = b.activity(300, 200);
    const a2 = b.activity(450, 200);
    const a3 = b.activity(600, 200);
    const branchEnd = b.end(750, 200);
    b.flow(start, split);
    b.flow(split, next, { caseValue: "true" });
    b.flow(next, end);
    b.flow(split, a1, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(a1, a2);
    b.flow(a2, a3);
    b.flow(a3, branchEnd);
    const mf = b.build();
    const three = { ...settings, shortBranchActions: 3 };

    fixLayout(mf, three);

    for (const o of [a1, a2, a3, branchEnd]) assert.equal(o.relativeMiddlePoint.x, split.relativeMiddlePoint.x, "in one column under the decision");
    assert.ok(a1.relativeMiddlePoint.y < a2.relativeMiddlePoint.y && a2.relativeMiddlePoint.y < a3.relativeMiddlePoint.y && a3.relativeMiddlePoint.y < branchEnd.relativeMiddlePoint.y);
    assert.deepEqual(lintFlowDocument(mf, three), []);
});

test("a U-turn finds a way past a branch row underneath: between the rows, or else over the top", () => {
    // From a screenshot: the first decision's false branch runs right underneath the second decision, whose false
    // outcome U-turns to the merge after the loop. Below that branch row is blocked, so it goes between the rows (or
    // over the top when that does not fit).
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const first = b.decision(150, 0);
    const second = b.decision(300, 0);
    const loop = b.loop(700, 0, 600, 160);
    b.activity(100, 80, loop.objectCollection.objects);
    const merge = b.merge(1100, 0);
    const end = b.end(1200, 0);
    const c1 = b.activity(150, 150), c2 = b.activity(300, 150), c3 = b.activity(450, 150);
    const cEnd = b.end(600, 150);
    b.flow(start, first, { bezier: true });
    b.flow(first, second, { caseValue: "true", bezier: true });
    b.flow(second, loop, { caseValue: "true", bezier: true });
    b.flow(loop, merge, { bezier: true });
    b.flow(merge, end, { bezier: true });
    b.flow(first, c1, { caseValue: "false", origin: 2, destination: 0, bezier: true });
    b.flow(c1, c2, { bezier: true });
    b.flow(c2, c3, { bezier: true });
    b.flow(c3, cEnd, { bezier: true });
    const u = b.flow(second, merge, { caseValue: "false", origin: 2, destination: 2, bezier: true });
    const mf = b.build();
    const short = { ...settings, shortBranchActions: 2 };

    fixLayout(mf, short);

    assert.equal(u.originConnectionIndex, u.destinationConnectionIndex, "a U-turn");
    const messages = lintFlowDocument(mf, short).map(v => v.message);
    assert.ok(!messages.some(m => m.includes("runs through")), messages.join("; "));
});

test("a short branch after an error handler runs straight down, end event included", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const call = b.activity(200, 0);
    const end = b.end(400, 0);
    const log = b.activity(200, 200);
    const errorEnd = b.end(400, 200); // drawn to the right
    b.flow(start, call);
    b.flow(call, end);
    b.flow(call, log, { errorHandler: true, origin: 2, destination: 0 });
    const last = b.flow(log, errorEnd);
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(lintFlowDocument(mf, settings), []);
    assert.equal(log.relativeMiddlePoint.x, call.relativeMiddlePoint.x);
    assert.equal(errorEnd.relativeMiddlePoint.x, log.relativeMiddlePoint.x, "end event straight below");
    assert.deepEqual([last.originConnectionIndex, last.destinationConnectionIndex], [2, 0]);
});

test("a short branch after an object type outcome continues in the direction it was drawn", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const split = b.decision(200, 0);
    Object.assign(split, { $Type: "Microflows$InheritanceSplit" });
    const sideways = b.activity(400, 0);
    const sidewaysEnd = b.end(500, 100); // drawn below
    const below = b.activity(200, 200);
    const belowEnd = b.end(400, 200); // drawn to the right
    const inheritance = (entity: string) => ({ caseValues: [{ $ID: entity, $Type: "Microflows$InheritanceCase", value: entity }] });
    b.flow(start, split);
    Object.assign(b.flow(split, sideways), inheritance("Shop.Car"));
    b.flow(sideways, sidewaysEnd);
    Object.assign(b.flow(split, below, { origin: 2, destination: 0 }), inheritance("Shop.Bike"));
    const last = b.flow(below, belowEnd);
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(lintFlowDocument(mf, settings), []);
    assert.equal(belowEnd.relativeMiddlePoint.x, below.relativeMiddlePoint.x, "drawn below: end event straight below");
    assert.deepEqual([last.originConnectionIndex, last.destinationConnectionIndex], [2, 0]);
    assert.equal(sidewaysEnd.relativeMiddlePoint.y, sideways.relativeMiddlePoint.y, "drawn sideways: continues on the row");
});

test("branches next to each other may stand closer than an arrow length, as no arrow runs between them", () => {
    const narrow = { ...settings, arrowLength: 20 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const a1 = b.activity(200, 0);
    const a2 = b.activity(400, 0);
    const end = b.end(600, 0);
    const log1 = b.activity(200, 150);
    const log2 = b.activity(400, 150);
    for (const log of [log1, log2]) log.size.width = 130; // 10px wider than the activities above them
    const end1 = b.end(200, 250);
    const end2 = b.end(400, 250);
    b.flow(start, a1);
    b.flow(a1, a2);
    b.flow(a2, end);
    b.flow(a1, log1, { errorHandler: true, origin: 2, destination: 0 });
    b.flow(log1, end1, { origin: 2, destination: 0 });
    b.flow(a2, log2, { errorHandler: true, origin: 2, destination: 0 });
    b.flow(log2, end2, { origin: 2, destination: 0 });
    const mf = b.build();

    fixLayout(mf, narrow);

    assertNoOverlaps(mf);
    assert.equal(log1.relativeMiddlePoint.y, log2.relativeMiddlePoint.y, "side by side on one row");
    assert.deepEqual(lintFlowDocument(mf, narrow), []);
});

test("labels next to each other may also stand a few pixels apart", () => {
    const narrow = { ...settings, arrowLength: 20 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const a1 = b.activity(200, 0);
    const a2 = b.activity(400, 0);
    const end = b.end(600, 0);
    const log1 = b.activity(200, 150);
    const log2 = b.activity(400, 150);
    const end1 = b.end(200, 250);
    const end2 = b.end(400, 250);
    b.flow(start, a1);
    b.flow(a1, a2);
    b.flow(a2, end);
    b.flow(a1, log1, { errorHandler: true, origin: 2, destination: 0 });
    b.flow(log1, end1, { origin: 2, destination: 0 });
    b.flow(a2, log2, { errorHandler: true, origin: 2, destination: 0 });
    b.flow(log2, end2, { origin: 2, destination: 0 });
    const mf = b.build();
    // Return value labels 136px wide under end events whose middles are 140px apart: 4px between them.
    useLabels(obj => (obj === end1 || obj === end2 ? { name: "empty", type: "List of ArticleSelectHelper" } : undefined));
    useTextMeasurer(text => (text.startsWith("List") ? 136 : 30));
    try {
        fixLayout(mf, narrow);
    } finally {
        useLabels();
        useTextMeasurer(text => text.length * 7);
    }

    assert.equal(log1.relativeMiddlePoint.y, log2.relativeMiddlePoint.y, "side by side on one row");
    assert.equal(end1.relativeMiddlePoint.y, end2.relativeMiddlePoint.y);
});

test("decisions in a row move apart so each branch fits next to the one before it", () => {
    const narrow = { ...settings, arrowLength: 20 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    let previous: { $ID: string } = start;
    const branchStarts: { relativeMiddlePoint: { y: number } }[] = [];
    for (let i = 0; i < 3; i++) {
        const split = b.decision(200 + 300 * i, 0);
        const change = b.activity(200 + 300 * i, 150);
        const show = b.activity(350 + 300 * i, 150);
        const merge = b.merge(350 + 300 * i, 0);
        b.flow(previous, split);
        b.flow(split, merge, { caseValue: "true" });
        b.flow(split, change, { caseValue: "false", origin: 2, destination: 0 });
        b.flow(change, show);
        b.flow(show, merge, { origin: 0, destination: 2 });
        branchStarts.push(change);
        previous = merge;
    }
    const end = b.end(1200, 0);
    b.flow(previous, end);
    const mf = b.build();

    fixLayout(mf, narrow);

    assertNoOverlaps(mf);
    assert.deepEqual(new Set(branchStarts.map(c => c.relativeMiddlePoint.y)).size, 1, "every branch on the same row");
    assert.deepEqual(lintFlowDocument(mf, narrow), []);
});

test("a flow back to an earlier merge goes around the objects in between, not through them", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const merge = b.merge(100, 0);
    const act = b.activity(250, 0);
    const split = b.decision(450, 0);
    const next = b.activity(650, 0);
    const end = b.end(850, 0);
    const retry = b.activity(450, 150);
    b.flow(start, merge);
    b.flow(merge, act);
    b.flow(act, split);
    b.flow(split, next, { caseValue: "true" });
    b.flow(next, end);
    b.flow(split, retry, { caseValue: "false", origin: 2, destination: 0 });
    const back = b.flow(retry, merge, { origin: 3, destination: 1, bezier: true }); // drawn straight across
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual([back.originConnectionIndex, back.destinationConnectionIndex], [2, 2], "a U-turn underneath");
    assert.deepEqual(lintFlowDocument(mf, settings), []);
});

test("an activity's error branch fits next to the branch of the decision after it, with a longer arrow between them", () => {
    const narrow = { ...settings, arrowLength: 20 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const upload = b.activity(200, 0);
    upload.size.width = 110;
    const split = b.decision(330, 0);
    split.size.width = 90;
    const next = b.activity(500, 0);
    const end = b.end(700, 0);
    const errorLog = b.activity(200, 200);
    const errorEnd = b.end(200, 300);
    const falseLog = b.activity(330, 150);
    const falseEnd = b.end(330, 250);
    for (const log of [errorLog, falseLog]) log.size.width = 160; // 40px wider than usual: the decision must move 40px
    b.flow(start, upload);
    b.flow(upload, split);
    b.flow(split, next, { caseValue: "true" });
    b.flow(next, end);
    b.flow(upload, errorLog, { errorHandler: true, origin: 2, destination: 0 });
    b.flow(errorLog, errorEnd, { origin: 2, destination: 0 });
    b.flow(split, falseLog, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(falseLog, falseEnd, { origin: 2, destination: 0 });
    const mf = b.build();

    fixLayout(mf, narrow);

    assertNoOverlaps(mf);
    assert.equal(errorLog.relativeMiddlePoint.y - upload.relativeMiddlePoint.y, 30 + 20 + 30, "the error branch on its first row, not pushed down");
    assert.ok(falseLog.relativeMiddlePoint.x - 80 >= errorLog.relativeMiddlePoint.x + 80, "next to the decision's branch");
    assert.deepEqual(lintFlowDocument(mf, narrow), []);
});

test("activities get their default height back, and the lint reports any other height", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const tall = b.activity(200, 0);
    tall.size.height = 90;
    const end = b.end(400, 0);
    b.flow(start, tall);
    b.flow(tall, end);
    const mf = b.build();
    const heights = () => lintFlowDocument(mf, settings).filter(v => v.message.includes("high")).map(v => v.message);
    assert.deepEqual(heights(), ["Activity is 90px high, expected 60px."]);

    fixLayout(mf, settings);

    assert.equal(tall.size.height, 60);
    assert.deepEqual(heights(), []);
});

test("a branch behind another branch on its row moves down, so its line into their merge does not run through it", () => {
    // From VAL_PurchaseOrder: the first decision's false outcome rejoins the merge at the end of the second decision's
    // branch, on the same row, with that whole branch in between.
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const first = b.decision(150, 0);
    const second = b.decision(300, 0);
    const end = b.end(500, 0);
    const feedback = b.activity(150, 150);
    const step1 = b.activity(300, 150);
    const step2 = b.activity(450, 150);
    const merge = b.merge(600, 150);
    const mergeEnd = b.end(700, 150);
    b.flow(start, first);
    b.flow(first, second, { caseValue: "true" });
    b.flow(second, end, { caseValue: "true" });
    b.flow(first, feedback, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(second, step1, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(step1, step2);
    b.flow(step2, merge);
    b.flow(feedback, merge, { bezier: true });
    b.flow(merge, mergeEnd);
    const mf = b.build();

    fixLayout(mf, settings);

    assertNoOverlaps(mf);
    const messages = lintFlowDocument(mf, settings).map(v => v.message);
    assert.ok(!messages.some(m => m.includes("runs through")), messages.join("; "));
    // Nor does it run right along them: lines into the merge keep half an arrow length from every other object.
    const graph = buildGraph(mf);
    for (const flow of graph.flows.filter(f => f.destination === merge.$ID)) {
        const from = graph.nodes.get(flow.origin)!.obj;
        for (const p of bezierPoints(flow, from, merge)) {
            for (const other of [feedback, step1, step2, first, second, start, end, mergeEnd].filter(o => o !== from)) {
                const r = drawnRect(other, other.relativeMiddlePoint);
                const gap = Math.hypot(Math.max(0, r.left - p.x, p.x - r.right), Math.max(0, r.top - p.y, p.y - r.bottom));
                assert.ok(gap >= 50 / 2 - 1, `line from ${from.$ID} passes ${gap.toFixed(0)}px from ${other.$ID}`);
            }
        }
    }
});

test("a long variable name in a branch makes the arrow before its decision longer, it does not push the branch down", () => {
    // From VAL_PurchaseOrder: the label under the false branch's activity hangs just under the branch beside it.
    const narrow = { ...settings, arrowLength: 20 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const call = b.activity(150, 0);
    const split = b.decision(300, 0);
    const end = b.end(450, 0);
    const log = b.activity(150, 100);
    const logEnd = b.end(150, 200);
    const retrieve = b.retrieve(300, 120);
    (retrieve.action as unknown as { outputVariableName: string }).outputVariableName = "DH_Supplier_1DH_Supplier_1DH_Supplier_1"; // 273px
    const retrieveEnd = b.end(300, 220);
    b.flow(start, call);
    b.flow(call, split);
    b.flow(split, end, { caseValue: "true" });
    b.flow(call, log, { errorHandler: true, origin: 2, destination: 0 });
    b.flow(log, logEnd, { origin: 2, destination: 0 });
    b.flow(split, retrieve, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(retrieve, retrieveEnd, { origin: 2, destination: 0 });
    const mf = b.build();

    fixLayout(mf, narrow);

    assertNoOverlaps(mf);
    assert.equal(retrieve.relativeMiddlePoint.y, split.relativeMiddlePoint.y + 30 + 50 + 30, "the branch stays on its first row");
    assert.deepEqual(lintFlowDocument(mf, narrow), []);
});

test("a U-turn goes over the top when underneath it would cross another branch's lines", () => {
    // From a flow: the first decision's false outcome U-turns to the merge after an activity, whose error handler leads
    // to a second decision whose true outcome rejoins that merge. Underneath, the U-turn would cross those lines; over
    // the top it crosses nothing.
    const narrow = { ...settings, arrowLength: 20, variableLabelGap: 30 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const first = b.decision(150, 0);
    const act = b.activity(330, 0);
    const merge = b.merge(510, 0);
    const end = b.end(650, 0);
    const second = b.decision(330, 100);
    const notFound = b.activity(330, 220);
    const notFoundEnd = b.end(330, 330);
    b.flow(start, first);
    b.flow(first, act, { caseValue: "true" });
    b.flow(act, merge);
    b.flow(merge, end);
    b.flow(act, second, { errorHandler: true, origin: 2, destination: 0 });
    b.flow(second, merge, { caseValue: "true", origin: 1, destination: 2, bezier: true });
    b.flow(second, notFound, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(notFound, notFoundEnd, { origin: 2, destination: 0 });
    const u = b.flow(first, merge, { caseValue: "false", origin: 2, destination: 2, bezier: true });
    const mf = b.build();

    fixLayout(mf, narrow);

    assert.deepEqual([u.originConnectionIndex, u.destinationConnectionIndex], [0, 0], "over the top");
    assert.deepEqual(lintFlowDocument(mf, narrow), []);
});

test("a merge that only gathers loop-backs goes under the merge it leads back to", () => {
    // From a screenshot: two retry branches meet in a merge of their own, which leads back to the merge before them.
    // That merge's inputs all come from further along, so it was never placed and its lines ran through everything.
    const narrow = { ...settings, arrowLength: 20, variableLabelGap: 30 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const merge = b.merge(100, 0);
    const act = b.activity(250, 0);
    const found = b.decision(400, 0);
    const workday = b.decision(550, 0);
    const end = b.end(700, 0);
    const retry1 = b.activity(400, 150);
    const retry2 = b.activity(550, 150);
    const back = b.merge(300, -200); // dropped above the row
    b.flow(start, merge);
    b.flow(merge, act);
    b.flow(act, found);
    b.flow(found, workday, { caseValue: "true" });
    b.flow(workday, end, { caseValue: "true" });
    b.flow(found, retry1, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(workday, retry2, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(retry1, back, { bezier: true });
    b.flow(retry2, back, { bezier: true });
    b.flow(back, merge, { bezier: true });
    const mf = b.build();

    const result = fixLayout(mf, narrow);

    assert.deepEqual(result.warnings, []);
    assert.equal(back.relativeMiddlePoint.x, merge.relativeMiddlePoint.x, "right under the merge");
    assert.ok(back.relativeMiddlePoint.y > merge.relativeMiddlePoint.y, "below it");
    assert.deepEqual(lintFlowDocument(mf, narrow), []);
});

test("branches that loop back past a branch hanging down go up, so their lines cannot cross it", () => {
    // From a screenshot: between the merge and the two retry decisions, another decision's false branch goes down. Retry
    // branches underneath would loop back across its line; above the row nothing is in the way.
    const narrow = { ...settings, arrowLength: 20, variableLabelGap: 30 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const merge = b.merge(100, 0);
    const check = b.decision(250, 0);
    const found = b.decision(400, 0);
    const workday = b.decision(550, 0);
    const end = b.end(700, 0);
    const tooLate = b.activity(250, 150);
    const tooLateEnd = b.end(400, 150);
    const retry1 = b.activity(400, 150);
    const retry2 = b.activity(550, 150);
    const back = b.merge(300, 300);
    b.flow(start, merge);
    b.flow(merge, check);
    b.flow(check, found, { caseValue: "true" });
    b.flow(check, tooLate, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(tooLate, tooLateEnd);
    b.flow(found, workday, { caseValue: "true" });
    b.flow(workday, end, { caseValue: "true" });
    b.flow(found, retry1, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(workday, retry2, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(retry1, back, { bezier: true });
    b.flow(retry2, back, { bezier: true });
    b.flow(back, merge, { bezier: true });
    const mf = b.build();

    fixLayout(mf, narrow);

    for (const retry of [retry1, retry2]) assert.ok(retry.relativeMiddlePoint.y < found.relativeMiddlePoint.y, "above the row");
    assert.ok(tooLate.relativeMiddlePoint.y > check.relativeMiddlePoint.y, "the other branch stays down");
    assert.deepEqual(lintFlowDocument(mf, narrow), []);
});

test("a decision's outcome past a loop with a loop inside it goes around the whole loop", () => {
    // From a screenshot: the outcome that skips the loop ran straight through it once the loop had a loop inside it
    // and stood taller than the row.
    const narrow = { ...settings, arrowLength: 20, variableLabelGap: 30 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const split = b.decision(150, 0);
    const outer = b.loop(500, 0, 660, 240);
    const i1 = b.activity(100, 120, outer.objectCollection.objects);
    const i2 = b.activity(250, 120, outer.objectCollection.objects);
    const inner = b.loop(500, 120, 300, 200);
    b.objects.pop(); // the inner loop belongs inside the outer one
    outer.objectCollection.objects.push(inner);
    const merge = b.merge(900, 0);
    const end = b.end(1000, 0);
    b.flow(start, split);
    b.flow(split, outer, { caseValue: "true" });
    b.flow(split, merge, { caseValue: "false", bezier: true });
    b.flow(i1, i2);
    b.flow(i2, inner);
    b.flow(outer, merge);
    b.flow(merge, end);
    const mf = b.build();

    fixLayout(mf, narrow);

    assert.deepEqual(lintFlowDocument(mf, narrow), []);
});

test("a branch does not go down past something its line would run through", () => {
    // From a screenshot: the false branch of the decision after a merge went down past the activity on the true branch
    // of an earlier decision's branch, and its line ran straight through that activity.
    const narrow = { ...settings, arrowLength: 20, decisionArrowLength: 50, variableLabelGap: 30 };
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const d0 = b.decision(100, 0);
    const d1 = b.decision(200, 0);
    const d2 = b.decision(200, 100);
    const shown = b.activity(350, 100);
    const end1 = b.end(450, 100);
    const other = b.activity(200, 200);
    const end2 = b.end(300, 200);
    const merge = b.merge(300, 0);
    const d3 = b.decision(400, 0);
    const done = b.activity(500, 0);
    const end3 = b.end(600, 0);
    const change = b.activity(400, 300);
    const end4 = b.end(500, 300);
    b.flow(start, d0);
    b.flow(d0, d1, { caseValue: "true" });
    b.flow(d0, merge, { caseValue: "false", origin: 0, destination: 0, bezier: true });
    b.flow(d1, merge, { caseValue: "true" });
    b.flow(d1, d2, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(d2, shown, { caseValue: "true" });
    b.flow(shown, end1);
    b.flow(d2, other, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(other, end2);
    b.flow(merge, d3);
    b.flow(d3, done, { caseValue: "true" });
    b.flow(done, end3);
    b.flow(d3, change, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(change, end4);
    const mf = b.build();

    fixLayout(mf, narrow);

    // Up, with the earlier branch still right under its decision (moving that down instead makes its arrow too long).
    assert.deepEqual(lintFlowDocument(mf, narrow), []);
    assert.ok(change.relativeMiddlePoint.y < d3.relativeMiddlePoint.y, "the branch goes up");
});

/** Flows that run through an object they do not start or end at, as Studio Pro draws their lines. */
function linesThroughObjects(mf: Microflows.Microflow): string[] {
    const graph = buildGraph(mf);
    const found: string[] = [];
    for (const flow of graph.flows) {
        const origin = graph.nodes.get(flow.origin)!.obj;
        const destination = graph.nodes.get(flow.destination)!.obj;
        const route = bezierPoints(flow, origin, destination);
        for (const { obj } of graph.nodes.values()) {
            if (obj === origin || obj === destination || obj.$Type === "Microflows$MicroflowParameter" || obj.$Type === "Microflows$Annotation") continue;
            const r = drawnRect(obj, obj.relativeMiddlePoint);
            const through = route.some(
                (p, i) => i > 0 && Math.min(p.x, route[i - 1].x) < r.right - 1 && Math.max(p.x, route[i - 1].x) > r.left + 1 && Math.min(p.y, route[i - 1].y) < r.bottom - 1 && Math.max(p.y, route[i - 1].y) > r.top + 1
            );
            if (through) found.push(`${flow.origin} -> ${flow.destination} runs through ${obj.$ID}`);
        }
    }
    return found;
}

/** Pairs of flows (not sharing an end) whose lines, as Studio Pro draws them, cross or touch (closer than 5px). */
function crossingLines(mf: Microflows.Microflow): string[] {
    const graph = buildGraph(mf);
    const lines = graph.flows.map(f => ({ f, p: bezierPoints(f, graph.nodes.get(f.origin)!.obj, graph.nodes.get(f.destination)!.obj) }));
    const turn = (a: Point, b: Point, c: Point) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    const cross = (p: Point[], q: Point[]) =>
        p.some((b, i) => i > 0 && q.some((d, j) => j > 0 && turn(p[i - 1], b, q[j - 1]) * turn(p[i - 1], b, d) < 0 && turn(q[j - 1], d, p[i - 1]) * turn(q[j - 1], d, b) < 0));
    const toSegment = (p: Point, a: Point, b: Point) => {
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
        return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
    };
    const touch = (p: Point[], q: Point[]) => p.some(a => q.some((d, j) => j > 0 && toSegment(a, q[j - 1], d) < 5));
    const found: string[] = [];
    lines.forEach((x, i) =>
        lines.slice(i + 1).forEach(y => {
            const shared = [y.f.origin, y.f.destination].some(e => e === x.f.origin || e === x.f.destination);
            if (!shared && (cross(x.p, y.p) || touch(x.p, y.p))) found.push(`${x.f.origin} -> ${x.f.destination} crosses ${y.f.origin} -> ${y.f.destination}`);
        })
    );
    return found;
}

for (const name of ["branch-past-sideways-branch", "rejoin-under-branch-rows", "rejoin-past-branch-rows", "dead-end-branch-before-rejoin", "dead-ends-around-rejoin-row", "decision-below-with-outcome-up"]) {
    test(`real flow '${name}': no line runs through an object or crosses another line`, () => {
        // Flows from screenshots, layout data only. Settings as in those apps.
        const mf = JSON.parse(readFileSync(new URL(`../test/flows/${name}.json`, import.meta.url), "utf8")) as Microflows.Microflow;
        fixLayout(mf, { ...DEFAULT_SETTINGS, arrowLength: 20, decisionArrowLength: 50, variableLabelGap: 30 });
        assert.deepEqual(linesThroughObjects(mf), []);
        assert.deepEqual(crossingLines(mf), []);
    });
}

test("a branch that ends goes up when an earlier branch on the row still has to go back to a merge", () => {
    // From a screenshot: three decisions in a row; the false branches of the first two meet in a merge that leads to its
    // own end, the third one's false branch ends. Hanging down, it took the row the other two needed.
    const mf = JSON.parse(readFileSync(new URL("../test/flows/dead-end-branch-before-rejoin.json", import.meta.url), "utf8")) as Microflows.Microflow;
    fixLayout(mf, { ...DEFAULT_SETTINGS, arrowLength: 20, decisionArrowLength: 50, variableLabelGap: 30 });
    const at = (id: string) => mf.objectCollection.objects.find(o => o.$ID.startsWith(id))!.relativeMiddlePoint;
    assert.ok(at("g0a2bf").y < at("gd4f73").y, "the branch that ends goes up");
    assert.ok(at("gac1d1").y > at("g4bdb1").y && at("gac1d1").y - at("g4bdb1").y <= 30 + 50 + 30, "the second branch stays right under its decision");
});

test("only the branches that end right above an earlier branch's way back to its merge go up", () => {
    // From a screenshot: more decisions with branches that end after the ones above. Only those over the merge and what
    // follows it go up; the ones further along go down as usual.
    const mf = JSON.parse(readFileSync(new URL("../test/flows/dead-ends-around-rejoin-row.json", import.meta.url), "utf8")) as Microflows.Microflow;
    fixLayout(mf, { ...DEFAULT_SETTINGS, arrowLength: 20, decisionArrowLength: 50, variableLabelGap: 30 });
    const at = (id: string) => mf.objectCollection.objects.find(o => o.$ID.startsWith(id))!.relativeMiddlePoint;
    for (const [decision, first] of [["gce1f4", "g3e426"], ["gc1790", "g896d7"]]) assert.ok(at(first).y < at(decision).y, `${first} goes up`);
    for (const [decision, first] of [["gd4f73", "g0a2bf"], ["g9d0e6", "g22320"], ["geb539", "g16b29"]]) assert.ok(at(first).y > at(decision).y, `${first} goes down`);
});

test("a decision below whose outcome goes up moves aside and is entered from the left", () => {
    // From a screenshot: a false branch starts with a decision whose false outcome goes up to a merge on the row above;
    // straight below its origin, that line ran through the origin.
    const mf = JSON.parse(readFileSync(new URL("../test/flows/decision-below-with-outcome-up.json", import.meta.url), "utf8")) as Microflows.Microflow;
    const settings = { ...DEFAULT_SETTINGS, arrowLength: 20, decisionArrowLength: 50, variableLabelGap: 30 };
    fixLayout(mf, settings);
    const at = (id: string) => mf.objectCollection.objects.find(o => o.$ID.startsWith(id))!.relativeMiddlePoint;
    assert.ok(at("g6753a").x > at("geb539").x && at("g6753a").y > at("geb539").y, "the decision moves to the right, below");
    const into = (mf.flows as Microflows.SequenceFlow[]).find(f => f.origin.startsWith("geb539") && f.destination.startsWith("g6753a"))!;
    assert.deepEqual([into.originConnectionIndex, into.destinationConnectionIndex], [2, 3], "out of the bottom, into the left side");
    assert.deepEqual(lintFlowDocument(mf, settings).filter(v => v.elementId === into.$ID), []);
});

test("input parameters stay where they are unless fixParameters is on", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const a1 = b.activity(200, 0);
    const param = b.parameter(400, 200);
    b.flow(start, a1);
    const mf = b.build();

    fixLayout(mf, settings);

    assert.deepEqual(param.relativeMiddlePoint, { x: 400, y: 200 });
});

test("fixParameters stacks the parameters above the start event, keeping their order", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const a1 = b.activity(200, 0);
    const lower = b.parameter(400, 200);
    const upper = b.parameter(50, -90, 100);
    const note = b.annotation(400, 260);
    b.flow(start, a1);
    b.annotationFlow(note, lower);
    const mf = b.build();

    const result = fixLayout(mf, { ...settings, fixParameters: true });

    // Start event top at -10, 65px gap, then 30px parameters with 47px between them.
    assert.deepEqual(lower.relativeMiddlePoint, { x: 0, y: -90 });
    assert.deepEqual(upper.relativeMiddlePoint, { x: 0, y: -167 });
    assert.deepEqual(start.relativeMiddlePoint, { x: 0, y: 0 }, "start event stays where it is");
    assert.deepEqual(note.relativeMiddlePoint, { x: 0, y: -90 + 60 }, "an annotation follows its parameter");
    assert.ok(result.movedObjects >= 3);

    // Already in place: nothing moves.
    assert.equal(fixLayout(mf, { ...settings, fixParameters: true }).movedObjects, 0);
});

test("fixParameters stacks the parameters above an object that stands above the start event", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const a1 = b.activity(200, 0);
    const blocker = b.activity(0, -80); // not connected, so it stays where it is
    const lower = b.parameter(400, 200);
    const upper = b.parameter(50, -90);
    b.flow(start, a1);
    const mf = b.build();

    fixLayout(mf, { ...settings, fixParameters: true });

    assert.deepEqual(blocker.relativeMiddlePoint, { x: 0, y: -80 });
    assert.deepEqual(lower.relativeMiddlePoint, { x: 0, y: -172 });
    assert.deepEqual(upper.relativeMiddlePoint, { x: 0, y: -249 });
});
