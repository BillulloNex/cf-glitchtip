// Sends an exception, a message and logs with the real @sentry/node SDK.
// Usage: DSN=... RUN=... node node-sdk.mjs
import * as Sentry from "@sentry/node";

const { DSN, RUN } = process.env;
Sentry.init({ dsn: DSN, environment: "e2e", release: `e2e@${RUN}`, enableLogs: true });

function chargeCard(order) {
  return order.customer.card.charge(); // TypeError: order.customer is undefined
}

Sentry.setTag("run", RUN);
Sentry.addBreadcrumb({ category: "checkout", message: `opened cart for run ${RUN}`, level: "info" });
try {
  chargeCard({ id: 1 });
} catch (err) {
  Sentry.captureException(err);
}
Sentry.captureMessage(`e2e node message ${RUN}`, "warning");
Sentry.logger.info(`e2e node log info ${RUN}`, { runId: RUN, step: "checkout" });
Sentry.logger.error(`e2e node log error ${RUN}`, { runId: RUN });

const ok = await Sentry.flush(10_000);
console.log(JSON.stringify({ sdk: "node", flushed: ok }));
