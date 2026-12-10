# FunTS 1.0

Upgrade `clemfun-ts` and `clemfun-ts-front` together. The batch wire format changed in 1.0.

```ts
import { CreateApp, Reply } from "clemfun-ts";

const app = CreateApp();
app.authorize("/items", (_body, { request }) =>
    request.res?.locals.user ? true : Reply(401, "Sign in"));
app.in("/items")
    .shape({ id: "" })
    .batch(true)
    .dynamic(({ id }) => Reply(200, { id }), { id: "" });

// Install middleware that sets res.locals.user before starting the app.
const server = await app.start(3000);
```

- Batch-enabled routes require a policy registered with `app.authorize(path, policy)`. Return `true` to allow a call or `Reply(4xxOr5xx, body)` to deny it. For a public route, explicitly register `() => true`. Enable batching on the first pipeline for the route. `.batch(true)` applies to both same-route and mixed batching.
- FunTS evaluates the route policy for each logical call before running any pipeline steps. The first argument is that call’s payload. `context.request` is the actual outer HTTP request; `context.path` and `context.mode` identify the logical destination and transport. For mixed `/batch` calls, Express middleware mounted on the destination path does not run; mount identity middleware where it also covers `/batch` and do per-resource authorization in the route policy.
- All FunTS replies are JSON. Use `Reply(status, body)` instead of `[status, body]`. Arrays, `false`, `0`, and `""` are successful data; `null` and `undefined` become JSON `null`. Use `Skip` to try the next pipeline. `.close()` replies with JSON `null`.
- Shape checks verify own properties and types recursively, allow extra properties, and distinguish arrays, objects and `null`. Array examples validate the positions they contain. Pipeline callbacks receive the request context as an optional second argument; assertions run without an HTTP request.
- `start()` returns a promise for the listening HTTP server and awaits startup assertions. Use literal route paths and regenerate the exported schema after upgrading.

Same-route batches POST a JSON array with `batched: true`. Mixed batches POST `[path, body, batched]` entries to `/batch`. Valid envelopes return HTTP 200 and a positional array of `{ status, body }` results, including per-call failures. A same-route batch inside a mixed request has its own result array. Batches run sequentially within each HTTP request and accept at most 50 calls total; mixed batches cannot nest other mixed wire batches.
