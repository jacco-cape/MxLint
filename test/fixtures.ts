import type { Microflows } from "@mendix/extensions-api";

/** Builds plain objects shaped like the Studio Pro model, enough for lint and layout. */
export class FlowBuilder {
    private nextId = 1;
    readonly objects: Microflows.MicroflowObject[] = [];
    readonly flows: Microflows.SequenceFlow[] = [];
    readonly annotationFlows: Microflows.AnnotationFlow[] = [];

    private add<T extends Microflows.MicroflowObject>(type: T["$Type"], x: number, y: number, width: number, height: number, into = this.objects, extra = {}): T {
        const obj = { $ID: `o${this.nextId++}`, $Type: type, relativeMiddlePoint: { x, y }, size: { width, height }, ...extra } as unknown as T;
        into.push(obj);
        return obj;
    }

    start(x = 0, y = 0, into?: Microflows.MicroflowObject[]) {
        return this.add<Microflows.StartEvent>("Microflows$StartEvent", x, y, 20, 20, into);
    }
    /** An input parameter: a box wider than it is high. */
    parameter(x: number, y: number, width = 140) {
        return this.add<Microflows.MicroflowParameterObject>("Microflows$MicroflowParameterObject", x, y, width, 30, this.objects, { name: `Param${this.nextId}` });
    }
    end(x: number, y: number, into?: Microflows.MicroflowObject[]) {
        return this.add<Microflows.EndEvent>("Microflows$EndEvent", x, y, 20, 20, into);
    }
    activity(x: number, y: number, into?: Microflows.MicroflowObject[]) {
        return this.add<Microflows.ActionActivity>("Microflows$ActionActivity", x, y, 120, 60, into);
    }
    /** An activity that shows its output variable's name underneath, like a retrieve. */
    retrieve(x: number, y: number, into?: Microflows.MicroflowObject[]) {
        return this.add<Microflows.ActionActivity>("Microflows$ActionActivity", x, y, 120, 60, into, {
            action: { $ID: `a${this.nextId++}`, $Type: "Microflows$RetrieveAction", outputVariableName: "Device" }
        });
    }
    decision(x: number, y: number, into?: Microflows.MicroflowObject[]) {
        return this.add<Microflows.ExclusiveSplit>("Microflows$ExclusiveSplit", x, y, 60, 60, into);
    }
    merge(x: number, y: number, into?: Microflows.MicroflowObject[]) {
        return this.add<Microflows.ExclusiveMerge>("Microflows$ExclusiveMerge", x, y, 40, 40, into);
    }
    annotation(x: number, y: number, into?: Microflows.MicroflowObject[]) {
        return this.add<Microflows.Annotation>("Microflows$Annotation", x, y, 200, 50, into, { caption: "Note" });
    }
    annotationFlow(from: { $ID: string }, to: { $ID: string }) {
        const flow = { $ID: `f${this.nextId++}`, $Type: "Microflows$AnnotationFlow", origin: from.$ID, destination: to.$ID } as unknown as Microflows.AnnotationFlow;
        this.annotationFlows.push(flow);
        return flow;
    }
    loop(x: number, y: number, width: number, height: number) {
        return this.add<Microflows.LoopedActivity>("Microflows$LoopedActivity", x, y, width, height, this.objects, {
            objectCollection: { $ID: `c${this.nextId++}`, $Type: "Microflows$MicroflowObjectCollection", objects: [] },
            loopSource: { $ID: `s${this.nextId++}`, $Type: "Microflows$IterableList", listVariableName: "OrderList", variableName: "IteratorOrder" }
        });
    }

    flow(
        from: { $ID: string },
        to: { $ID: string },
        options: { origin?: number; destination?: number; errorHandler?: boolean; caseValue?: string; bezier?: boolean } = {}
    ) {
        const flow = {
            $ID: `f${this.nextId++}`,
            $Type: "Microflows$SequenceFlow",
            origin: from.$ID,
            destination: to.$ID,
            originConnectionIndex: options.origin ?? 1,
            destinationConnectionIndex: options.destination ?? 3,
            isErrorHandler: options.errorHandler ?? false,
            caseValues: options.caseValue === undefined ? [] : [{ $ID: `cv${this.nextId++}`, $Type: "Microflows$EnumerationCase", value: options.caseValue }],
            line: options.bezier
                ? { $ID: `l${this.nextId++}`, $Type: "Microflows$BezierCurve", originControlVector: { width: 30, height: 0 }, destinationControlVector: { width: -30, height: 0 } }
                : { $ID: `l${this.nextId++}`, $Type: "Microflows$OrthogonalPath", segmentPositions: [123] }
        } as unknown as Microflows.SequenceFlow;
        this.flows.push(flow);
        return flow;
    }

    build(): Microflows.Microflow {
        return {
            $ID: "mf",
            $Type: "Microflows$Microflow",
            name: "MyFlow",
            flows: [...this.flows, ...this.annotationFlows],
            objectCollection: { $ID: "root", $Type: "Microflows$MicroflowObjectCollection", objects: this.objects }
        } as unknown as Microflows.Microflow;
    }
}
