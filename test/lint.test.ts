import assert from "node:assert/strict";
import { test } from "node:test";
import { lintFlowDocument } from "../src/core/lint";
import { DEFAULT_SETTINGS, parseSettings, splitSettings } from "../src/core/settings";
import { FlowBuilder } from "./fixtures";

const base = { ...DEFAULT_SETTINGS, arrowLength: 50, decisionArrowLength: 50, tolerance: 2, variableLabelGap: 20, shortBranchActions: 1 };
const settings = base;

test("a straight happy path with 50px arrows has no violations", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0); // right edge at 10
    const act = b.activity(120, 0); // 60..180
    const end = b.end(240, 0); // left edge at 230
    b.flow(start, act);
    b.flow(act, end);
    assert.deepEqual(lintFlowDocument(b.build(), settings), []);
});

test("reports arrows that are too long, misaligned or backward", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const act = b.activity(150, 0); // gap 80
    const act2 = b.activity(330, 10); // off by 10px vertically
    const end = b.end(200, 10); // points backward
    b.flow(start, act);
    b.flow(act, act2);
    b.flow(act2, end);
    const messages = lintFlowDocument(b.build(), settings).map(v => v.message);
    assert.deepEqual(messages, [
        "Flow is 80px long, expected 50px.",
        "Flow is not horizontal (off by 10px).",
        "Flow points backward."
    ]);
});

test("happy flow must use the right and left sides", () => {
    const b = new FlowBuilder();
    const start = b.start(0, 0);
    const act = b.activity(0, 100);
    b.flow(start, act, { origin: 2, destination: 0 });
    assert.match(lintFlowDocument(b.build(), settings)[0].message, /right side/);
});

test("error handler and false outcome must go down or up", () => {
    const b = new FlowBuilder();
    const act = b.activity(0, 0); // bottom 30
    const errorEnd = b.end(0, 90); // top 80 -> gap 50, down
    const split = b.decision(300, 0); // top -30
    const falseEnd = b.end(300, -90); // bottom -80 -> gap 50, up
    const badEnd = b.end(500, 0);
    b.flow(act, errorEnd, { origin: 2, destination: 0, errorHandler: true });
    b.flow(split, falseEnd, { origin: 0, destination: 2, caseValue: "false" });
    b.flow(act, badEnd, { errorHandler: true }); // goes right
    const violations = lintFlowDocument(b.build(), settings);
    assert.equal(violations.length, 1);
    assert.match(violations[0].message, /^Error handler flow should go straight down/);
});

test("enumeration outcomes and flows into merges are not checked", () => {
    const b = new FlowBuilder();
    const split = b.decision(0, 0);
    const a = b.activity(400, 300);
    const merge = b.merge(900, -200);
    b.flow(split, a, { origin: 2, destination: 3, caseValue: "Red" });
    b.flow(a, merge, { origin: 1, destination: 2 });
    assert.deepEqual(lintFlowDocument(b.build(), settings), []);
});

test("settings fall back to defaults for missing or invalid values", () => {
    assert.deepEqual(parseSettings(null), DEFAULT_SETTINGS);
    assert.deepEqual(parseSettings("not json"), DEFAULT_SETTINGS);
    assert.deepEqual(parseSettings('{"arrowLength": 70, "tolerance": -1, "autoFix": false}'), { ...DEFAULT_SETTINGS, arrowLength: 70 });
    assert.equal(parseSettings("{}", '{"autoFixDelay": 4}').autoFixDelay, 4);
    assert.equal(parseSettings("{}", '{"autoFixDelay": 0}').autoFixDelay, 0, "immediately");
    assert.equal(parseSettings("{}", '{"autoFixDelay": 0.2}').autoFixDelay, 0.2);
    assert.equal(parseSettings("{}", '{"autoFixDelay": -1}').autoFixDelay, 1.5);
    assert.equal(parseSettings('{"autoFix": false}').autoFix, DEFAULT_SETTINGS.autoFix, "project file cannot override personal settings");
});

test("settings split between the project and personal files", () => {
    const settings = { ...DEFAULT_SETTINGS, arrowLength: 40, autoFix: false, autoFixDelay: 2, fixParameters: true };
    const split = splitSettings(settings);

    assert.deepEqual(split.user, { autoFix: false, autoFixDelay: 2 });
    assert.deepEqual(split.project, {
        arrowLength: 40,
        decisionArrowLength: DEFAULT_SETTINGS.decisionArrowLength,
        tolerance: DEFAULT_SETTINGS.tolerance,
        variableLabelGap: DEFAULT_SETTINGS.variableLabelGap,
        centerLoopContent: DEFAULT_SETTINGS.centerLoopContent,
        keepAnnotationsInLoops: DEFAULT_SETTINGS.keepAnnotationsInLoops,
        fixHappyPath: DEFAULT_SETTINGS.fixHappyPath,
        fixParameters: true,
        shortBranchActions: DEFAULT_SETTINGS.shortBranchActions,
        entityFirstVariables: DEFAULT_SETTINGS.entityFirstVariables
    });
    assert.deepEqual(parseSettings(JSON.stringify(split.project), JSON.stringify(split.user)), settings);
});

test("reports flows that run through other objects", () => {
    const b = new FlowBuilder();
    const split = b.decision(0, 0); // bottom 30
    const blocker = b.activity(0, 100); // 40..160 tall, right below the decision
    const merge = b.merge(300, 200);
    b.flow(split, merge, { caseValue: "false", origin: 2, destination: 3 }); // down through the activity, then right
    const messages = lintFlowDocument(b.build(), settings).map(v => v.message);
    assert.deepEqual(messages, ["'false' flow runs through activity."]);
});

test("the end event of a short false branch must go down as well", () => {
    const b = new FlowBuilder();
    const split = b.decision(0, 0); // bottom 30
    const act = b.activity(0, 110); // top 80, bottom 140
    const endRight = b.end(130, 110);
    b.flow(split, act, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(act, endRight);
    assert.deepEqual(lintFlowDocument(b.build(), settings).map(v => v.message), [
        "Flow should go straight down (or up when down is not possible)."
    ]);

    const c = new FlowBuilder();
    const split2 = c.decision(0, 0);
    const act2 = c.activity(0, 110);
    const endBelow = c.end(0, 200); // top 190 -> gap 50
    c.flow(split2, act2, { caseValue: "false", origin: 2, destination: 0 });
    c.flow(act2, endBelow, { origin: 2, destination: 0 });
    assert.deepEqual(lintFlowDocument(c.build(), settings), []);
});

test("false branches longer than the short-branch limit still end to the right; short error handler branches run down", () => {
    const settings = { ...base, shortBranchActions: 1 };
    const b = new FlowBuilder();
    const split = b.decision(0, 0);
    const a1 = b.activity(0, 110);
    const a2 = b.activity(170, 110);
    const end = b.end(290, 110);
    b.flow(split, a1, { caseValue: "false", origin: 2, destination: 0 });
    b.flow(a1, a2);
    b.flow(a2, end);
    const act = b.activity(600, 0);
    const log = b.activity(600, 110);
    const errorEnd = b.end(720, 110);
    b.flow(act, log, { errorHandler: true, origin: 2, destination: 0 });
    b.flow(log, errorEnd);
    assert.deepEqual(lintFlowDocument(b.build(), settings).map(v => v.message), ["Flow should go straight down (or up when down is not possible)."]);
});

test("vertical gaps below an activity's variable name are measured from the label", () => {
    // Retrieve at y 0 (box bottom 30, label bottom 50 with the default 20px label gap); arrow length 50.
    const ok = new FlowBuilder();
    const retrieve = ok.retrieve(0, 0);
    const end = ok.end(0, 110); // top 100 -> 50 below the label
    ok.flow(retrieve, end, { errorHandler: true, origin: 2, destination: 0 });
    assert.deepEqual(lintFlowDocument(ok.build(), settings), []);

    const tight = new FlowBuilder();
    const retrieve2 = tight.retrieve(0, 0);
    const end2 = tight.end(0, 90); // top 80 -> 50 below the box, but only 30 below the label
    tight.flow(retrieve2, end2, { errorHandler: true, origin: 2, destination: 0 });
    assert.deepEqual(lintFlowDocument(tight.build(), settings).map(v => v.message), ["Error handler flow is 30px long, expected 50px."]);
});

test("a false branch with up to the short-branch limit of actions must run straight down", () => {
    const three = { ...base, shortBranchActions: 3 };
    const build = (actions: number) => {
        const b = new FlowBuilder();
        const split = b.decision(0, 0);
        let previous: { $ID: string } = split;
        for (let i = 0; i < actions; i++) {
            const act = b.activity(150 * (i + 1), 110);
            b.flow(previous, act, i === 0 ? { caseValue: "false", origin: 2, destination: 0 } : {});
            previous = act;
        }
        const end = b.end(150 * (actions + 1), 110);
        b.flow(previous, end);
        return b.build();
    };
    const vertical = (n: number) => lintFlowDocument(build(n), three).filter(v => v.message.includes("straight down")).length;
    assert.equal(vertical(3), 3, "three actions: every arrow after the first must go down");
    assert.equal(vertical(4), 0, "four actions: longer than the limit, runs to the right");
});
