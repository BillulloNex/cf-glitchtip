"""Sends an exception and logs with the real Python sentry-sdk.

Usage: DSN=... RUN=... uv run --with sentry-sdk python e2e/python_sdk.py
"""
import json
import logging
import os

import sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration

DSN = os.environ["DSN"]
RUN = os.environ["RUN"]

# sentry-sdk 3.x: logs are sent by LoggingIntegration (2.x used enable_logs=True instead).
sentry_sdk.init(dsn=DSN, environment="e2e", release=f"e2e@{RUN}", integrations=[LoggingIntegration()])
sentry_sdk.set_tag("run", RUN)

log = logging.getLogger("e2e.python")
log.setLevel(logging.INFO)
log.info("e2e python log info %s", RUN)
log.warning("e2e python log warning %s", RUN)


def parse_amount(raw: str) -> int:
    return int(raw)  # ValueError


try:
    parse_amount(f"not-a-number-{RUN}")
except ValueError:
    sentry_sdk.capture_exception()

sentry_sdk.flush(timeout=10)
print(json.dumps({"sdk": "python", "version": sentry_sdk.VERSION}))
