"""Settings used by pytest: development mode, no secrets, no network."""

import os

os.environ["DJANGO_DEBUG"] = "1"
os.environ.pop("WTR_MODE", None)

from config.settings import *  # noqa: E402,F401,F403
