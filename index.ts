import { Store } from "./lib/store";
import express, { Express, json } from "express";
import type { Server } from "node:http";
import { EmptyPipeline, RegisteredPipeline } from "./lib/pipeline";
import { Authorize } from "./lib/processing";
import { ResetAsserts, RunAsserts } from "./lib/assertions";
import { store } from "./lib/internal";
import { CanonicalPath, Dispatch, DispatchMixedBatch, DispatchSingleBatch, Route, WireBody } from "./lib/batching";

export { Reply, Skip } from "./lib/reply";
export type { PipelineReply } from "./lib/reply";
export type { Authorize, RequestContext } from "./lib/processing";

const userStore = new Store();

const app = store.new<Express>("app", undefined);
const routes = store.new("routes", new Map<string, Route>());
let server: Server | undefined;
let started = false;

export function GetStore() {
    return userStore;
}

export function HasApp() {
    return app.get() !== undefined;
}

export function GetApp() {
    return app.get();
}

export function CreateApp(override: boolean = false) {
    if (app.get() !== undefined) {
        if(!override) {   
            throw new Error("App already exists");
        }
        server?.close();
        server = undefined;
        started = false;
        routes.set(new Map());
        ResetAsserts();
    }
    app.set(express());
    return EmptyPipeline(RegisterPipeline, StartApp, RegisterAuthorization);
}

export function GetExpress() {
    return app.get();
}

export const Helpers = {
    ShapeFrom: (shape: any) => {
        switch(typeof shape) {
            case "string": return "";
            case "bigint": return 0;
            case "number": return 0;
            case "boolean": return false;
            case "function": throw new Error("Cannot create shape from function");
            case "object": {
                if(shape === null) return null;
                if(Array.isArray(shape)) {
                    return shape.map(Helpers.ShapeFrom);
                }
                return Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, Helpers.ShapeFrom(v)]));
            }
            case "undefined": return undefined;
            default: throw new Error("Unsupported type: " + typeof shape);
        }
    }
}

async function StartApp(port: number = 3000, ignoreFailedAssertions: boolean = false): Promise<Server> {
    const expressApp = app.get();
    if (!expressApp) throw new Error("App does not exist");
    if (started) throw new Error("App already started");
    const allRoutes = routes.get();
    if (!Array.from(allRoutes.values()).some(route => route.pipelines.length)) throw new Error("No pipelines registered");
    for (const [path, route] of allRoutes) {
        if (route.batching && !route.authorize) {
            throw new Error(`Batch-enabled route ${path} requires an authorization policy`);
        }
    }
    started = true;
    try {
        if (!await RunAsserts() && !ignoreFailedAssertions) throw new Error("Failed assertions");
        if (app.get() !== expressApp) throw new Error("App was replaced while starting");
    } catch (error) {
        if (app.get() === expressApp) started = false;
        throw error;
    }
    const parse = json({ strict: false, inflate: false });
    allRoutes.forEach((route, path) => {
        if (!route.pipelines.length) return;
        expressApp.post(route.path, parse, async (request, res) => {
            const batched = request.get("batched") === "true";
            const context = { request, path, mode: batched ? "single-batch" : "direct" } as const;
            const reply = batched
                ? await DispatchSingleBatch(route, request.body, context)
                : await Dispatch(route, request.body, context);
            res.status(reply.status).json(WireBody(reply));
        });
    });
    expressApp.post("/batch", parse, async (request, res) => {
        const reply = await DispatchMixedBatch(allRoutes, request);
        res.status(reply.status).json(WireBody(reply));
    });
    return new Promise((resolve, reject) => {
        const listener = expressApp.listen(port, error => {
            if (error) reject(error);
            else resolve(listener);
        });
        server = listener;
    });
}

function GetRoute(path: string) {
    if (started) throw new Error("Cannot register routes after starting the app");
    if (!/^\/(?:[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\/?)?$/.test(path) ||
        path.split("/").some(part => part === "." || part === "..")) {
        throw new Error(`Expected a literal FunTS route: ${path}`);
    }
    const canonical = CanonicalPath(path);
    if (canonical === "/batch") throw new Error("/batch is reserved");
    const allRoutes = routes.get();
    if (!allRoutes.has(canonical)) allRoutes.set(canonical, { path, pipelines: [], batching: false });
    return allRoutes.get(canonical);
}

function RegisterPipeline(value: RegisteredPipeline) {
    const route = GetRoute(value.in);
    if (value.batching !== undefined) {
        if (route.pipelines.length && value.batching !== route.batching) {
            throw new Error(`Conflicting batching settings for ${value.in}; configure the first pipeline`);
        }
        route.batching = value.batching;
    }
    route.pipelines.push(value.pipeline);
}

function RegisterAuthorization(path: string, authorize: Authorize) {
    const route = GetRoute(path);
    if (route.authorize) throw new Error(`Authorization already configured for ${path}`);
    if (typeof authorize !== "function") throw new TypeError("Expected an authorization function");
    route.authorize = authorize;
}
