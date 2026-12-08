/** Minimal stand-in for `cloudflare:workers` in Node unit tests. */
export class DurableObject<E = unknown> {
  constructor(
    public ctx: any,
    public env: E,
  ) {}
}
