"""Point every TavilyClient at a fake API, without touching the app's code."""
import os

import tavily

_original_init = tavily.TavilyClient.__init__


def use_fake_api(url):
    def init(self, *args, **kwargs):
        kwargs["api_base_url"] = url
        _original_init(self, *args, **kwargs)

    tavily.TavilyClient.__init__ = init
    os.environ["TAVILY_API_KEY"] = "tvly-test"
    os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1,localhost"
