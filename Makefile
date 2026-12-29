# dotagents の静的 lint と完全 CI ゲート（正典: docs/04_ci.md）。
# 依存: shellcheck（`brew install shellcheck` / ubuntu-latest は同梱）・node/npx・Python 3。
# `make ci` の clean HOME test は Codex CLI 0.144.1 を完全 TOML parser として使う。
# markdownlint-cli2 は再現性のためバージョン固定。
SHELL := /bin/bash
# Native Windows GNU Make exports PWD as C:/..., while Git Bash creates
# symlinks using /c/... paths. Let Bash reconstruct PWD so isolated-HOME
# assertions compare one canonical path form on every host.
unexport PWD
MDLINT := npx --yes markdownlint-cli2@0.23.0
ifeq ($(OS),Windows_NT)
PYTHON := python
else
ifeq ($(OS),Windows_NT)
PYTHON := python
else
# Homebrewは既定以外の版を python3 として公開しない。tomllib（3.11以上）を持つ最初の版を使う。
PYTHON := $(shell for p in python3 python3.14 python3.13 python3.12 python3.11; do if "$$p" -c 'import tomllib' >/dev/null 2>&1; then echo "$$p"; exit 0; fi; done; echo python3)
endif
endif

# Make owns the CPU budget; nested Node suites must not multiply it per gate.
.PHONY: lint lint-sh lint-py lint-js lint-md lint-constitution lint-current-docs lint-skills lint-hooks test-constitution test-current-docs test-pick-model test-ci-plan test-install test-update test-core-authority test-oracle test-factory-core test-factory-reporter test-factory-scan test-factory-wire test-lattice-cutover ci ci-macos help

lint: lint-sh lint-py lint-js lint-md lint-constitution lint-current-docs lint-skills lint-hooks ## 静的 lint + skill/hook smoke

lint-sh: ## shellcheck: install.sh + bin/ と tests/ の shell スクリプト（python は lint-py へ）
	shellcheck install.sh $$(grep -lE '^#!.*sh$$' bin/*.sh tests/**/*.sh)

lint-py: ## bin/ と lib/ の Python script を構文チェック（py_compile・依存なし）
	@for f in $$(grep -lE '^#!.*python' bin/*.sh) lib/*.py; do $(PYTHON) -m py_compile "$$f" && echo "py-syntax OK: $$f"; done

lint-js: ## bin/・scripts/ の Node.js script を構文チェック
	@for f in bin/*.mjs scripts/*.mjs; do node --check "$$f"; done

lint-md: ## markdownlint（緩い設定・生きた正典のみ / .markdownlint-cli2.jsonc）
	$(MDLINT)

lint-constitution: ## 共通憲法＋host deltaと生成物の完全一致を照合
	./bin/verify-constitution-parity.sh

lint-current-docs: ## 現行状態ページのdriftとlocal link切れを検出
	node bin/render-current-docs.mjs --check

lint-skills: ## Codex skill の frontmatter と安全契約を静的検証
	bash tests/skills/smoke.sh

lint-hooks: ## Claude / Codex / Grok / Cursor hook の空打ち smoke
	bash tests/hooks/smoke.sh
	bash tests/hooks/grok-smoke.sh
	bash tests/hooks/cursor-smoke.sh

test-constitution: ## 共通憲法generatorの冪等性とdrift拒否
	node --test --test-concurrency=1 tests/constitution/generation.test.mjs

test-current-docs: ## 現行状態ページの生成・drift・link切れ
	node --test --test-concurrency=1 tests/docs/current-docs.test.mjs

test-pick-model: ## 子のハーネス×モデル×effort選定（02とJev）
	node --test --test-concurrency=1 tests/pick-model/*.test.mjs

test-ci-plan: ## 変更分類と最終合否のfail-closed契約
	node --test --test-concurrency=1 tests/ci/*.test.mjs

test-install: ## 隔離 HOME の install/profile/config apply 検証
	$(PYTHON) tests/install/onepassword.test.py
	bash tests/install/apply-claude-config.sh
	bash tests/install/quoted-hook-command.sh
	bash tests/install/codex-hook-dead-interpreter.sh
	bash tests/install/apply-grok-config.sh
	bash tests/install/apply-cursor-config.sh
	bash tests/install/install-unai.sh
	bash tests/install/linux-prerequisite-packages.sh
	bash tests/install/linux-runner-registration.sh
	bash tests/install/mac-runner-umask.sh
	bash tests/install/mac-runner-apply.sh
	bash tests/install/mac-orphan-reaper.sh
	bash tests/install/linux-runner-docker-apply.sh
	bash tests/install/linux-ssh-keys.sh
	node --test --test-concurrency=1 tests/install/runner-profile.test.mjs tests/install/runner-docker.test.mjs
	bash tests/install/clean-home.sh
	bash tests/install/setup-linux-factory.sh
	bash tests/install/setup-linux-workstation-factory.sh
	bash tests/install/setup-macos-factory.sh

test-update: ## cron 最小 PATH で NVM 配下の npm を解決できることを検証
	node --test --test-concurrency=1 tests/update/source-update.test.mjs tests/update/product-setup.test.mjs tests/update/npm-retired.test.mjs tests/update/npm-runtime-context.test.mjs tests/update/finalize-report.test.mjs tests/update/typesafe-setup.test.mjs tests/update/pinned-skill.test.mjs tests/update/op-secret.test.mjs tests/update/jev-setup.test.mjs tests/update/update-failure-report.test.mjs
	bash tests/update/throughline-bootstrap.sh
	bash tests/update/cron-env.sh

test-core-authority: ## GPT core authority channel の新source条件（実issuer・host有効化なし）
	$(PYTHON) tests/update/context_trust_adapter_test.py -v
	$(PYTHON) tests/update/context_authority_phase_test.py -v
	$(PYTHON) tests/update/context_bootstrap_broker_test.py -v
	$(PYTHON) tests/update/context_original_node_test.py -v
	$(PYTHON) tests/update/context_public_registration_test.py -v
	node --test --test-concurrency=1 tests/update/core-authority-sources.test.mjs tests/update/public-core-executor.test.mjs tests/update/public-executor-release.test.mjs

test-oracle: ## Oracle wrapper のOS非依存な入口選択を検証
	bash tests/oracle/wrappers.sh

test-factory-core: ## 工場所有の互換入口と退役製品の配置を検証
	bash tests/factory-core/smoke.sh
	node --test --test-concurrency=1 tests/factory-node-runtime/*.test.mjs

test-factory-reporter: ## BugHub factory reporter のprivacy/outbox/retry/scheduler契約を検証
	node --test --test-concurrency=1 tests/factory-reporter/*.test.mjs

test-factory-scan: ## 工場管理製品scanの公開CLI・privacy・platform契約を検証
	node --test --test-concurrency=1 tests/factory-scan/*.test.mjs

test-factory-wire: ## 工場wire major別の固定製品集合・client互換契約を検証
	node --test --test-concurrency=1 tests/wire-v*/*.test.mjs


test-lattice-cutover: ## Lattice wire v4 cutover inventoryの固定blob・GFM抽出契約を検証
	node --test --test-concurrency=1 tests/lattice-cutover/*.test.mjs
	node bin/lattice-todo-inventory.mjs --verify-cutover

# 共有の macOS runner は1枠なので、Mac では macOS 固有の試験だけを走らせる（kitepon/testgate docs/ci-template.md）。
# Mac で全ゲートを回す時は PRODUCT_CI_MACOS_FULL=1。
MACOS_CI_TESTS := \
	tests/install/mac-orphan-reaper.sh \
	tests/install/mac-runner-apply.sh \
	tests/install/mac-runner-umask.sh \
	tests/install/setup-macos-factory.sh \
	tests/install/clean-home.sh \
	tests/factory-core/smoke.sh \
	tests/hooks/smoke.sh \
	tests/hooks/cursor-smoke.sh \
	tests/hooks/grok-smoke.sh \
	tests/update/cron-env.sh \
	tests/factory-node-runtime/node-runtime.test.mjs \
	tests/factory-reporter/runner-scaler.test.mjs \
	tests/factory-reporter/runtime-context.test.mjs

ci-macos: $(addprefix macos-ci/,$(MACOS_CI_TESTS)) ## macOS 固有の試験だけ

macos-ci/%.sh:
	bash $*.sh

macos-ci/%.mjs:
	node --test --test-concurrency=1 $*.mjs

UNAME_S ?= $(shell uname -s)
CI_GATES := lint test-constitution test-current-docs test-pick-model test-ci-plan test-install test-update test-core-authority test-oracle test-factory-core test-factory-reporter test-factory-scan test-factory-wire test-lattice-cutover
ifeq ($(strip $(UNAME_S)),Darwin)
ifneq ($(strip $(PRODUCT_CI_MACOS_FULL)),1)
CI_GATES := ci-macos
endif
endif

ci: $(CI_GATES) ## ローカル/CI 共通のゲート（Mac は macOS 固有だけ）

help: ## タスク一覧
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) \
		| awk 'BEGIN{FS=":.*?## "}{printf "  %-10s %s\n", $$1, $$2}'
