import worker from "../src/index.js";
export const onRequest = (ctx) => worker.fetch(ctx.request, ctx.env, ctx);
