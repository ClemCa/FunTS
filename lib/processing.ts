import type { Request } from "express";
import { IsReply, PipelineReply, Reply, Skip } from "./reply";

export type RequestContext = Readonly<{
    request: Request;
    path: string;
    mode: "direct" | "single-batch" | "mixed-batch";
}>;

export type Authorize = (body: unknown, context: RequestContext) =>
    true | PipelineReply | Promise<true | PipelineReply>;

export type PipelineSteps = [string, any, any?][];

export async function PipelineStep(
    pipeline: PipelineSteps,
    body: unknown,
    context?: RequestContext,
    stopAt?: number,
    noSideEffects = false,
) {
    for (const [index, [action, value]] of pipeline.entries()) {
        if (index === stopAt) return { body, stopped: true };
        switch (action) {
            case "where":
                if (!await value(body, context)) return { body };
                break;
            case "shape":
                if (!CheckShape(value, body)) return { body };
                break;
            case "do":
                if (!noSideEffects) await value(body, context);
                break;
            case "pass":
                body = { ...Object(body), ...value };
                break;
            case "transform":
                body = await value(body, context);
                break;
            case "close":
                return { body, reply: Reply(200, null) };
            case "status":
                return { body, reply: value as PipelineReply };
            case "static":
                return { body, reply: Reply(200, value) };
            case "dynamic": {
                const result = await value(body, context);
                if (result === Skip) return { body };
                return { body, reply: IsReply(result) ? result : Reply(200, result) };
            }
        }
    }
    return { body, stopped: pipeline.length === stopAt };
}

function CheckShape(shape: unknown, body: unknown): boolean {
    if (shape === null || body === null) return shape === body;
    if (typeof shape !== typeof body) return false;
    if (typeof shape !== "object") return true;
    if (Array.isArray(shape) !== Array.isArray(body)) return false;
    return Object.entries(shape).every(([key, value]) =>
        Object.prototype.hasOwnProperty.call(body, key) && CheckShape(value, body[key]));
}
