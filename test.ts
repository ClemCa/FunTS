import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { CreateApp, GetExpress, Reply, Skip } from "./index";

async function main() {
    const app = CreateApp();
    GetExpress().use((req, res, next) => {
        res.locals.user = req.get("authorization");
        next();
    });

    app.authorize("/protected", (_body, { request }) =>
        request.res.locals.user === "test-user" ? true : Reply(401, "Sign in"));
    app.in("/protected/")
        .shape({ value: 0 })
        .batch(true)
        .dynamic(({ value }) => {
            if (value === -1) return Reply(422, "Invalid value");
            if (value === -2) throw new Error("private error details");
            if (value === -3) return Skip;
            return Reply(201, [value, 1]);
        }, [0])
        .accepted({ value: 2 }, Reply(201, [2, 1]))
        .rejected({ value: "2" });
    app.in("/protected").static(false);
    app.in("/private").static("private");
    app.in("/shape").shape({ nested: { ok: false } }).static(null);
    assert.throws(() => app.in("/BaTcH/").close(), /reserved/);
    assert.deepEqual(app.schema()["private"].$, { input: {}, output: "private" });

    const server = await app.start(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    async function post(path: string, body: unknown, batched = false, authorized = true) {
        const response = await fetch(url + path, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "batched": String(batched),
                ...(authorized ? { authorization: "test-user" } : {}),
            },
            body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
    }

    try {
        assert.deepEqual(await post("/protected", { value: 2 }), { status: 201, body: [2, 1] });
        assert.deepEqual(await post("/protected", { value: -3 }), { status: 200, body: false });
        assert.equal((await post("/protected", { value: 2 }, false, false)).status, 401);
        assert.deepEqual(await post("/protected", [{ value: 2 }], true, false), {
            status: 200, body: [{ status: 401, body: "Sign in" }],
        });
        assert.deepEqual(await post("/batch", [["/protected", { value: 2 }, false]], false, false), {
            status: 200, body: [{ status: 401, body: "Sign in" }],
        });
        assert.deepEqual(await post("/protected", [{ value: 2 }, { value: -1 }, { value: -2 }], true), {
            status: 200,
            body: [
                { status: 201, body: [2, 1] },
                { status: 422, body: "Invalid value" },
                { status: 500, body: "Internal server error" },
            ],
        });
        assert.deepEqual(await post("/batch/", [
            ["/protected", [{ value: 2 }], true],
            ["/private", {}, false],
            ["/missing", {}, false],
        ]), {
            status: 200,
            body: [
                { status: 200, body: [{ status: 201, body: [2, 1] }] },
                { status: 403, body: "Batching is disabled for this route" },
                { status: 404, body: "Not found" },
            ],
        });
        assert.equal((await post("/private", [{}], true)).status, 403);
        assert.equal((await post("/protected", {}, true)).status, 400);
        assert.equal((await post("/batch", [["/batch/", [], false]])).status, 400);
        assert.equal((await post("/batch", [["/protected", Array(51).fill({ value: 1 }), true]])).status, 413);
        assert.equal((await post("/shape", { nested: {} })).status, 404);
        assert.deepEqual(await post("/shape", { nested: { ok: true } }), { status: 200, body: null });
    } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }

    const next = CreateApp(true);
    next.in("/unconfigured").batch(true).close();
    await assert.rejects(next.start(0), /requires an authorization policy/);
}

void main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
