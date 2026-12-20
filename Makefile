.PHONY: install
install: ## Install the virtual environment and install the pre-commit hooks
	@echo "🚀 Creating virtual environment using uv"
	@uv sync
	@uv run pre-commit install

.PHONY: check
check: ## Run code quality tools.
	@echo "🚀 Checking lock file consistency with 'pyproject.toml'"
	@uv lock --locked
	@echo "🚀 Linting code: Running pre-commit"
	@uv run pre-commit run -a
	@echo "🚀 Static type checking: Running ty"
	@uv run ty check src tests
	@echo "🚀 Checking for obsolete dependencies: Running deptry"
	@uv run deptry src

.PHONY: test
test: ## Test the code with pytest
	@echo "🚀 Testing code: Running pytest"
	@uv run python -m pytest

.PHONY: web-install
web-install: ## Install the web app's dependencies
	@cd web && npm ci

.PHONY: web
web: ## Start the web app with live reload
	@cd web && npm run dev

.PHONY: web-build
web-build: ## Rebuild web/viewer.html
	@cd web && npm run build

.PHONY: screenshots
screenshots: ## Retake the README screenshots from the hosted app (or URL=http://localhost:5173)
	@cd web && node scripts/screenshots.mjs $(URL)

.PHONY: web-test
web-test: ## Type check, lint and test the web app, including shader against Python
	@cd web && npm run check && npm run lint && npm test && npm run test:e2e

.PHONY: data
data: ## Re-bake the field and the web data from the stored mesh
	@uv run python tools/build_data.py

.PHONY: wasm
wasm: ## Recompile the C++ core for the web app
	@uv run --group wasm python tools/build_wasm.py

.PHONY: fixtures
fixtures: ## Re-run Python for the shader parity tests
	@uv run python tools/make_fixtures.py

.PHONY: build
build: clean-build ## Build wheel file
	@echo "🚀 Creating wheel file"
	@uvx --from build pyproject-build --installer uv

.PHONY: clean-build
clean-build: ## Clean build artifacts
	@echo "🚀 Removing build artifacts"
	@uv run python -c "import shutil; import os; shutil.rmtree('dist') if os.path.exists('dist') else None"

.PHONY: docs-test
docs-test: ## Test if documentation can be built without warnings or errors
	@uv run zensical build -s

.PHONY: docs
docs: ## Build and serve the documentation
	@uv run zensical serve

.PHONY: help
help:
	@uv run python -c "import re; \
	[[print(f'\033[36m{m[0]:<20}\033[0m {m[1]}') for m in re.findall(r'^([a-zA-Z_-]+):.*?## (.*)$$', open(makefile).read(), re.M)] for makefile in ('$(MAKEFILE_LIST)').strip().split()]"

.DEFAULT_GOAL := help
