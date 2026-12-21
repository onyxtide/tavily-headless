"""The page against a fake Tavily API: no key needed, no credits spent.

    python tests/fake_app.py [port]
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fake_client import use_fake_api  # noqa: E402
from fake_tavily import FakeTavily  # noqa: E402

use_fake_api(FakeTavily().start().url)

import app  # noqa: E402

app.run(port=int(sys.argv[1]) if len(sys.argv) > 1 else 8000)
