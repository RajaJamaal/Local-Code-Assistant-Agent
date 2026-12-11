"""Contract tests: every message in protocol/examples.json matches lca.protocol.

The extension's tests check the same file (vscode-extension/test/protocol.test.ts),
so a message both sides accept here is one both sides agree on.
"""

import json
from pathlib import Path
from typing import Any

import pytest

from lca.protocol import NOTIFICATIONS, REQUESTS, ErrorCode

EXAMPLES = json.loads(
    (Path(__file__).resolve().parents[1] / "protocol" / "examples.json").read_text()
)["messages"]


def _ids(entry: dict[str, Any]) -> str:
    return entry["name"]


@pytest.mark.parametrize("entry", EXAMPLES, ids=_ids)
def test_example_matches_the_protocol(entry: dict[str, Any]):
    message = entry["message"]
    assert message["jsonrpc"] == "2.0"
    if "method" in message and "id" in message:
        assert entry["from"] == "client", "the server sends no requests"
        params_type, _ = REQUESTS[message["method"]]
        parsed = params_type.model_validate(message["params"])
        assert parsed.dump() == message["params"], "field names round-trip exactly"
    elif "method" in message:
        assert entry["from"] == "server", "the client sends no notifications"
        parsed = NOTIFICATIONS[message["method"]].model_validate(message["params"])
        assert parsed.dump() == message["params"]
    elif "error" in message:
        assert message["error"]["code"] in {int(code) for code in ErrorCode}
    else:
        _, result_type = REQUESTS[entry["responseTo"]]
        if result_type is None:
            assert message["result"] is None
        else:
            assert result_type.model_validate(message["result"]).dump() == message["result"]


def test_every_method_has_an_example():
    seen = {e["message"].get("method") for e in EXAMPLES} | {e.get("responseTo") for e in EXAMPLES}
    assert set(REQUESTS) | set(NOTIFICATIONS) <= seen
