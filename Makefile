# Common tasks. `make check` runs everything CI runs, except the audits.

PY_REQS := .venv/audit-requirements.txt

# The evaluations' timings count, and an idle suspend once paused a trial for
# 17 s with the lid open. Where systemd-inhibit exists, sleep is blocked while
# they run; elsewhere they run as they are.
AWAKE := $(shell command -v systemd-inhibit >/dev/null 2>&1 && echo systemd-inhibit --what=sleep:idle --who=lca --why=\"An evaluation is measuring\")

.PHONY: setup check lint format typecheck test test-integration evals evals-quick evals-report audit build-extension package-extension clean

setup:            ## Install Python and extension dependencies from the lockfiles
	uv sync --locked
	cd vscode-extension && npm ci

check: lint typecheck test

lint:             ## ruff and ESLint, without changing files
	uv run --locked ruff check
	uv run --locked ruff format --check
	cd vscode-extension && npm run --silent lint

format:           ## Apply ruff's fixes and formatting
	uv run --locked ruff check --fix
	uv run --locked ruff format

typecheck:        ## mypy and the TypeScript compiler
	uv run --locked mypy
	cd vscode-extension && npx tsc -p ./ --noEmit && npx tsc -p tsconfig.integration.json --noEmit

test:             ## pytest with branch coverage, and the extension's unit tests
	uv run --locked pytest --cov
	cd vscode-extension && npm test --silent

test-integration: ## The extension inside VS Code (downloads it once; opens a window, or use xvfb-run)
	cd vscode-extension && npm run test:integration

evals:            ## Measure the shipped model setup, 36 trials (about 50 min on the laptop; resumes)
	$(AWAKE) uv run --locked lca eval run

evals-quick:      ## One repeat of every task in a fresh temporary folder (about 10 min), to check a change
	$(AWAKE) uv run --locked lca eval run --repeats 1 --out "$$(mktemp -d -t lca-evals-quick-XXXXXX)"

evals-report:     ## Rebuild docs/evals/README.md from docs/evals/results.jsonl, without a model
	uv run --locked lca eval report

audit:            ## Known vulnerabilities in the locked dependencies
	uv export --frozen --no-dev --no-emit-project --format requirements-txt --quiet > $(PY_REQS)
	uvx pip-audit --requirement $(PY_REQS) --disable-pip --require-hashes
	cd vscode-extension && npm audit --audit-level=moderate

build-extension:
	cd vscode-extension && npm ci && npm run compile

package-extension: build-extension
	cd vscode-extension && npx --yes @vscode/vsce package

clean:
	rm -rf .venv vscode-extension/node_modules vscode-extension/dist vscode-extension/*.vsix \
		.pytest_cache .mypy_cache .ruff_cache .coverage htmlcov
