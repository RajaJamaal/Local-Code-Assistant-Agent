.PHONY: setup test-cli test-json test-llm test-all build-extension package-extension clean

setup:
	uv sync --locked

test-cli:
	uv run --locked python tests/manual/test_cli_simple_suite.py

test-json:
	uv run --locked python tests/manual/test_cli_json.py

test-llm:
	LANGGRAPH_AGENT_MOCK=1 uv run --locked python tests/manual/test_cli_langgraph_mock.py

test-all: test-cli test-json test-llm

build-extension:
	cd vscode-extension && npm ci && npm run compile

package-extension: build-extension
	cd vscode-extension && npx --yes @vscode/vsce package

clean:
	rm -rf .venv vscode-extension/node_modules vscode-extension/dist vscode-extension/*.vsix
