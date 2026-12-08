// Bundled with esbuild and loaded into a headless Chrome page served from a different origin,
// so requests to BeeLogs are real cross-origin fetches with ?sentry_key= query auth.
import * as Sentry from "@sentry/browser";

const { dsn, run } = window.__E2E__;
Sentry.init({ dsn, environment: "e2e", release: `e2e@${run}`, enableLogs: true });
Sentry.setTag("run", run);

window.e2eFlush = () => Sentry.flush(8000);

document.getElementById("buy").addEventListener("click", () => {
  Sentry.logger.info(`e2e browser log info ${run}`, { runId: run, button: "buy" });
  Sentry.logger.warn(`e2e browser log warn ${run}`, { runId: run });
  // Uncaught error, captured by the SDK's global handler.
  setTimeout(() => {
    const cart = undefined;
    cart.items.push(run); // TypeError
  }, 0);
});
