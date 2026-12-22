"""cli.py against a fake API: fake_cli.py <api url> <command...>"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fake_client import use_fake_api  # noqa: E402

use_fake_api(sys.argv.pop(1))

import cli  # noqa: E402

sys.exit(cli.main())
