const replyTag = Symbol("FunTS reply");

export const Skip = Symbol("FunTS skip");

export type PipelineReply<T = unknown> = {
    readonly [replyTag]: true;
    readonly status: number;
    readonly body: T;
};

export function Reply<T>(status: number, body: T): PipelineReply<T> {
    if (!Number.isInteger(status) || status < 200 || status > 599) {
        throw new RangeError("Reply status must be an integer from 200 to 599");
    }
    return { [replyTag]: true, status, body };
}

export function IsReply(value: unknown): value is PipelineReply {
    return typeof value === "object" && value !== null && value[replyTag] === true;
}
