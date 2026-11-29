// What `cloudflare:workers` gives the room, enough to run it in Node for tests.
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
