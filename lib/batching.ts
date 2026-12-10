import type { Request } from "express";
import { Authorize, PipelineStep, PipelineSteps, RequestContext } from "./processing";
import { IsReply, PipelineReply, Reply } from "./reply";

export const BatchLimit = 50;

export type Route = {
    path: string;
    pipelines: PipelineSteps[];
    batching: boolean;
    authorize?: Authorize;
};

export function CanonicalPath(path: string) {
    return `/${path.replace(/^\/+|\/+$/g, "").toLowerCase()}`;
}

export function WireBody(reply: PipelineReply) {
    return [204, 205, 304].includes(reply.status) ? null : reply.body ?? null;
}

function entry(reply: PipelineReply) {
    try {
        return { status: reply.status, body: JSON.parse(JSON.stringify(WireBody(reply))) };
    } catch {
        return { status: 500, body: "Internal server error" };
    }
}

export async function Dispatch(route: Route, body: unknown, context: RequestContext): Promise<PipelineReply> {
    if (!route) return Reply(404, "Not found");
    if (context.mode !== "direct" && (!route.batching || !route.authorize)) {
        return Reply(403, "Batching is disabled for this route");
    }
    try {
        if (route.authorize) {
            const decision = await route.authorize(body, context);
            if (decision !== true) {
                if (!IsReply(decision) || decision.status < 400) return Reply(500, "Invalid authorization reply");
                return decision;
            }
        }
        for (const pipeline of route.pipelines) {
            const result = await PipelineStep(pipeline, body, context);
            if (result.reply) return result.reply;
        }
        return Reply(404, "Not found");
    } catch {
        return Reply(500, "Internal server error");
    }
}

export async function DispatchSingleBatch(route: Route, bodies: unknown, context: RequestContext) {
    if (!Array.isArray(bodies)) return Reply(400, "Expected an array of request bodies");
    if (bodies.length > BatchLimit) return Reply(413, "Batch exceeds the request limit");
    if (route && (!route.batching || !route.authorize)) return Reply(403, "Batching is disabled for this route");

    const results = [];
    for (const body of bodies) results.push(entry(await Dispatch(route, body, context)));
    return Reply(200, results);
}

export async function DispatchMixedBatch(routes: Map<string, Route>, request: Request) {
    const calls: unknown = request.body;
    if (!Array.isArray(calls) || !calls.every(call =>
        Array.isArray(call) && call.length === 3 && typeof call[0] === "string" &&
        typeof call[2] === "boolean" && (call[2] === false || Array.isArray(call[1])))) {
        return Reply(400, "Expected [path, body, batched] entries");
    }
    if (calls.length > BatchLimit || calls.reduce((count, [, body, batched]) =>
        count + (batched ? Math.max(1, body.length) : 1), 0) > BatchLimit) {
        return Reply(413, "Batch exceeds the request limit");
    }
    if (calls.some(([path]) => CanonicalPath(path) === "/batch")) {
        return Reply(400, "Nested mixed batches are not supported");
    }

    const results = [];
    for (const [rawPath, body, batched] of calls) {
        const path = CanonicalPath(rawPath);
        const route = routes.get(path);
        const context = { request, path, mode: "mixed-batch" } as const;
        const reply = batched && route
            ? await DispatchSingleBatch(route, body, context)
            : await Dispatch(route, body, context);
        results.push(entry(reply));
    }
    return Reply(200, results);
}
