import { store } from "./internal";
import prompt from "prompt-sync";
import fs from "fs";
import type { Route } from "./batching";

export function Export(path?: string) {
    const g = GenerateSchema();
    const tsString = SchemaToExport(g);
    path ??= prompt("Enter path to save schema to: ");
    if (!path || path.trim() === "") {
        console.log("Empty name: cancelled export");
        return;
    }
    let defaultName = "schema";
    const currentWorkingDir = process.cwd();
    const mode = currentWorkingDir.indexOf("/") !== -1 ? "/" : "\\";
    if (path.substring(path.lastIndexOf(mode) + 1).indexOf(".") !== -1) {
        defaultName = path.substring(path.lastIndexOf(mode) + 1, path.lastIndexOf("."));
        path = path.substring(0, path.lastIndexOf(mode) + 1);
    }
    SaveWithDefault(path, tsString, defaultName, "ts", mode);
}

export function GetSchema() {
    return RawSchema(GenerateSchema());
}

function SaveWithDefault(path: string, content: string, defaultName: string, extension: string, mode: '/' | '\\') {
    if (path.endsWith(mode) || path.trim() === "") {
        path += defaultName;
    }
    if (!path.endsWith("." + extension)) {
        if (path.substring(path.lastIndexOf(mode) + 1).indexOf(".") !== -1) {
            path = path.substring(0, path.lastIndexOf("."));
        }
        path += "." + extension;
    }
    const dir = path.substring(0, path.lastIndexOf(mode));
    if (dir.trim() !== "" && !fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(path, content);
    console.log("Exported schema to " + path);
}

function SchemaToExport(schema: object) {
    const schemaString = SchemaToString(schema, 1);
    return `export type Schema = ${schemaString
        }\nconst raw = JSON.parse(${JSON.stringify(JSON.stringify(RawSchema(schema)))})
export const schema = {
   ...raw,
   "::": {}
} as unknown as Schema;
export default schema`;
}

function RawSchema(schema: object) {
    return Object.fromEntries(Object.entries(schema).map(([key, value]) => {
        if (!key.startsWith("$")) return [key, RawSchema(value)];
        if (key === "$" && Array.isArray(value)) {
            return [key, value.map(RawFormat)];
        }
        return [key, RawFormat(key === "$" ? value.format : value)];
    }));
}

function RawFormat([input, mode, template]: SchemaFormat) {
    const output = Array.isArray(mode) && mode[0] === "clemDyn" && mode.length === 2
        ? DeDyn(mode[1])
        : template;
    return { input, output: output ?? null };
}

function DeDyn(value: any) {
    if (value === null) return null;
    if (typeof value === "object") {
        if (Array.isArray(value)) {
            if (value.length === 0) return null;
            if (value.length === 1) {
                return [];
            }
            return DeDyn(value[0]); // first is default
        }
        return Object.fromEntries(Object.entries(value).map(([key, value]) => {
            return [key, DeDyn(value)];
        }));
    }
    return value;
}

function SchemaToString(schema: object, level = 0) {
    /* ex: (only the tip of the branch is shown)
    {
        a: [{a: 0}, undefined],
        b: [{b: ""}, "status"],
    }
    =>
    {
        a: ({a: number}) => void
        b: ({b: string}) => [StatusCode, string]
    }
    */
    const entries = Object.entries(schema);
    const spaces = "   ".repeat(level);
    const result = `{\n${spaces}${entries.map(([key, value]) => {
        if (key.startsWith("$")) {
            if (key === "$") {
                if (Array.isArray(value)) {
                    return "   $: [" + value.map((shape) => ConvertShapeToFunctionType(shape)).join(", ") + "]";
                }
                return `   $: ${ConvertShapeToFunctionType(value.format)}`;
            }
            return `   ${key}: ${ConvertShapeToFunctionType(value)}`;
        }
        return `   ${key}: ${SchemaToString(value, level + 1)}`;
    }).join(",\n" + spaces)
        }\n${spaces}}`;
    if (result.indexOf("=> unknown") !== -1) {
        const count = result.match(/=> unknown/g).length;
        console.warn(`Warning: ${count} return types in the schema are unknown`);
    }
    return result;
}

function ConvertShapeToFunctionType(shape: SchemaFormat) {
    const input = shape[0];
    const empty = input && !Array.isArray(input) && typeof input === "object" && Object.keys(input).length === 0;
    const params = empty ? "" : `args: ${TypeFromShape(input, false, false, true)}`;
    switch (shape[1]) {
        case "void": return `(${params}) => null`;
        case "status": return `(${params}) => string`;
        case "unknown": return `(${params}) => unknown`;
        default: { // ! there's likely a bug hiding here, especially in the dynamic part
            if (shape[1][0] === "clemDyn") {
                const variants = shape[1][1];
                if (!Array.isArray(variants)) {
                    return `(${params}) => ${TypeFromShape(variants, undefined, true)}`;
                }
                if (variants.length === 0) {
                    return `(${params}) => any`;
                }
                if (variants.length === 1) {
                    if (Array.isArray(variants[0])) {
                        return `(${params}) => (${variants[0].map((v) => TypeFromShape(v))
                            .reduce((acc, curr) => { if (acc.indexOf(curr) === -1) { acc.push(curr); } return acc; }, [])
                            .join(" | ")})[]`;
                    }
                    return `(${params}) => ${TypeFromShape(variants[0], undefined, true)}[]`;
                }
                return `(${params}) => (${variants.map((v) => TypeFromShape(v, undefined, true))
                    .reduce((acc, curr) => { if (acc.indexOf(curr) === -1) { acc.push(curr); } return acc; }, [])
                    .join(" | ")})`;
            }
            const [returnType] = shape[1];
            if (Array.isArray(returnType)) {
                if (returnType.length === 1) {
                    return `(${params}) => ${TypeFromShape(returnType[0])}[]`;
                } else if (returnType.length === 0) {
                    return `(${params}) => any[]`;
                }
            }
            return `(${params}) => ${TypeFromShape(returnType)}`;
        }
    }
}

type ReturnMode = "void" | "status" | "unknown" | [any] | ["clemDyn", any];
type SchemaFormat = [input: any, mode: ReturnMode, template: unknown];

function GenerateSchema() {
    const routes = store.get<Map<string, Route>>("routes");
    const pipes = Array.from(routes.values()).filter(route => route.pipelines.length).map(({ path, pipelines }) => {
        const shapes = pipelines.map((pipeline) => {
            const shapeStep = pipeline.find((p) => p[0] === "shape");
            const shape = shapeStep ? shapeStep[1] : {};
            const returnInfo = pipeline[pipeline.length - 1] as unknown as [string, any, any];
            if (returnInfo[0] === "close") {
                return [shape, "void", null] as SchemaFormat;
            } else if (returnInfo[0] === "status") {
                return [shape, "status", returnInfo[1].body] as SchemaFormat;
            } else if (returnInfo[0] === "dynamic") {
                if (returnInfo[2] === undefined) {
                    return [shape, "unknown", null] as SchemaFormat;
                }
                return [shape, ["clemDyn", returnInfo[2]], null] as SchemaFormat;
            } else {
                return [shape, typeof returnInfo[2] === "undefined" ? "unknown" : [returnInfo[2]], returnInfo[1]] as SchemaFormat;
            }
        })
            .filter((shape, i, arr) => arr.indexOf(shape) === i);
        if (path.startsWith("/")) {
            path = path.slice(1);
        }
        if (path.endsWith("/")) {
            path = path.slice(0, -1);
        }
        return [path, shapes] as [string, SchemaFormat[]];
    });
    return GroupByLevel(pipes);
}

function SafeName(name: string) {
    return IsNameSafe(name) ? name : JSON.stringify(name);
}

function IsNameSafe(name: string) {
    return /^[a-zA-Z_$][a-zA-Z_$0-9]*$/.test(name);
}

export function TypeFromShape<T extends object>(shape: T, includeBlanks = false, dynamicMode = false, wrapString = false): string {
    if (shape === null) return "null";
    if (Array.isArray(shape)) {
        if (dynamicMode) {
            if (shape.length === 0) {
                return "any";
            }
            if (shape.length === 1) {
                return TypeFromShape(shape[0], includeBlanks, dynamicMode) + "[]";
            }
            return shape.map((s) => TypeFromShape(s, includeBlanks, dynamicMode))
                .reduce((acc, curr) => { if (acc.indexOf(curr) === -1) { acc.push(curr); } return acc; }, [])
                .join(" | ");
        }
        return `[${shape.map((s) => TypeFromShape(s, includeBlanks, dynamicMode)).join(", ")}]`;
    }
    switch (typeof shape) {
        case "number":
            if (shape !== 0) {
                return (shape as number).toString();
            }
        case "boolean":
        case "bigint":
            return typeof shape;
        case "string":
            if ((shape as string).trim() === "") {
                return "string";
            }
            if (wrapString || dynamicMode) {
                return JSON.stringify(shape);
            }
            return shape;
        case "object":
            break;
        case "function": throw new Error("Functions cannot be used over network");
        case "undefined": return "undefined";
        default: throw new Error("Unsupported type: " + typeof shape);
    }
    const pairs = Object.entries(shape);
    const blanks = pairs.map(([key, value]) => {
        return SafeName(key);
    });
    const params = pairs.map(([key, value]) => {
        return `${SafeName(key)}: ${TypeFromShape(value, includeBlanks, dynamicMode)}`;
    });
    if (includeBlanks) {
        return `{${blanks.join(", ")}}: {${params.join(", ")}}`;
    }
    return `{${params.join(", ")}}`;
}

function GroupByLevel(pipelines: [string, SchemaFormat[]][]) {
    const grouped = Object.create(null);
    for (const [path, shapes] of pipelines) {
        const parts = path.split("/").filter((p) => p.length > 0);
        let current = grouped;
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            if (!Object.prototype.hasOwnProperty.call(current, part)) {
                current[part] = Object.create(null);
            }
            current = current[part];
        }
        let s = shapes.filter((shape, i, arr) => arr.findIndex((s) => s[0] === shape[0] && s[1] === shape[1]) === i);
        switch (s.length) {
            case 0: break;
            case 1: {
                // Keep overloads distinct from formats whose input shape is itself an array.
                current["$"] = { format: s[0] };
                break;
            }
            default: {
                current["$"] = s;
                for (const [i, shape] of s.entries()) {
                    current["$" + (i + 1)] = shape;
                }
                break;
            }
        }
    };
    return grouped;
}
