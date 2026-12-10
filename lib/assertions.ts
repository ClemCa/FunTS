import { isDeepStrictEqual } from "node:util";
import { DynamicAssertable, NoSideEffects, StaticAssertable, WithSideEffects } from "./app";
import { PipelineStep } from "./processing";
import { IsReply } from "./reply";
import { Store } from "./store";
const testingStore = new Store()
const tests = testingStore.new("tests", [] as ['pipeline' | 'inspect', ...any][]);

export function ResetAsserts() {
    tests.set([]);
}

export async function RunAsserts() {
    let passed = true;
    const tsts = tests.get();
    for (let i = 0; i < tsts.length; i++) {
        const test = tsts[i];
        switch (test[0]) {
            case "pipeline":
                if (!await TestPipeline(i+1, test[1], test[2], test[3], test[4], test[5])) {
                    passed = false;
                }
                break;
            case "inspect":
                if (!await InspectAt(i+1, test[1], test[2], test[3], test[4], test[5], test[6])) {
                    passed = false;
                }
                break;
        }
    }
    return passed;
}


export function MakeStaticAssertable<T extends (NoSideEffects | WithSideEffects)>(id: string, __value: [string, any][], noSideEffects: T) {
    if(noSideEffects === false) {
        return {
            accepted: (entry: any) => RegisterStaticTest<false>(id, __value, entry, true, noSideEffects),
            inspect: (entry: any, step: number, body: any) => RegisterInspectTest<false>(id, __value, step, entry, body, noSideEffects),
            rejected: (entry: any, body?: any) => RegisterStaticTest<false>(id, __value, entry, false, noSideEffects, body),
            withoutDo: () => MakeStaticAssertable(id, __value, true),
        } as StaticAssertable<WithSideEffects>;
    }
    return {
        accepted: (entry: any) => RegisterStaticTest<true>(id, __value, entry, true, noSideEffects),
        inspect: (entry: any, step: number, body: any) => RegisterInspectTest<true>(id, __value, step, entry, body, noSideEffects),
        rejected: (entry: any, body?: any) => RegisterStaticTest<true>(id, __value, entry, false, noSideEffects, body),
        withDo: () => MakeStaticAssertable<WithSideEffects>(id, __value, false),
    } as StaticAssertable<NoSideEffects>;
}

export function MakeDynamicAssertable<T extends boolean>(id: string, __value: [string, any][], noSideEffects: T) {
    if(noSideEffects === false) {
        return {
            accepted: (entry: any, exit: any) => RegisterDynamicTest<false>(id, __value, entry, true, noSideEffects, exit),
            inspect: (entry: any, step: number, body: any) => RegisterInspectTest<false>(id, __value, step, entry, body, noSideEffects),
            rejected: (entry: any, body?: any) => RegisterDynamicTest<false>(id, __value, entry, false, noSideEffects, undefined, body),
            withoutDo: () => MakeDynamicAssertable(id, __value, true),
        } as DynamicAssertable<WithSideEffects>;
    }
    return {
        accepted: (entry: any, exit: any) => RegisterDynamicTest<true>(id, __value, entry, true, noSideEffects, exit),
        inspect: (entry: any, step: number, body: any) => RegisterInspectTest<true>(id, __value, step, entry, body, noSideEffects),
        rejected: (entry: any, body?: any) => RegisterDynamicTest<true>(id, __value, entry, false, noSideEffects, undefined,  body),
        withDo: () => MakeDynamicAssertable<WithSideEffects>(id, __value, false),
    } as DynamicAssertable<NoSideEffects>;
}

export function RegisterStaticTest<T extends boolean>(id: string, __value: [string, any][], entry: object, expectation: boolean, noSideEffects: T, body?: object) {
    tests.update((tests) => {
        tests.push(['pipeline', id, __value, entry, {
            expectation,
            body: body
        }, noSideEffects]);
        return tests;
    });
    return MakeStaticAssertable(id, __value, noSideEffects);
}

export function RegisterDynamicTest<T extends boolean>(id: string, __value: [string, any][], entry: object, expectation: boolean, noSideEffects: T, exit?: object, body?: object) {
    tests.update((tests) => {
        tests.push(['pipeline', id, __value, entry, {
            expectation,
            result: exit,
            body: body
        }, noSideEffects]);
        return tests;
    });
    return MakeDynamicAssertable(id, __value, noSideEffects);
}

export function RegisterInspectTest<T extends boolean>(id: string, __value: [string, any][], step: number, entry: object, body: object, noSideEffects: T) {
    tests.update((tests) => {
        tests.push(['inspect', id, __value, step, entry, body, noSideEffects]);
        return tests;
    });
    return MakeStaticAssertable(id, __value, noSideEffects);
}

export async function TestPipeline(testNum: number, id: string, __value: [string, any][], entry: object, exit: {
    expectation: boolean;
    result?: unknown;
    body?: unknown;
}, noSideEffects: boolean) {
    const result = await PipelineStep(__value, entry, undefined, undefined, noSideEffects);
    const value = IsReply(exit.result) ? result.reply : result.reply?.body;
    const matched = Boolean(result.reply) === exit.expectation &&
        (exit.result === undefined || isDeepStrictEqual(exit.result, value)) &&
        (exit.body === undefined || isDeepStrictEqual(exit.body, result.body));
    if (!matched) console.error(`[Assertion #${testNum}] Pipeline ${id} did not match the expected outcome`);
    return matched;
}

async function InspectAt(testNum: number, id: string, __value: [string, any][], step: number, entry: object, body: object, noSideEffects: boolean) {
    const result = await PipelineStep(__value, entry, undefined, step, noSideEffects);
    const matched = result.stopped && isDeepStrictEqual(body, result.body);
    if (!matched) console.error(`[Assertion #${testNum}] Pipeline ${id} did not match the expected body at step ${step}`);
    return matched;
}
