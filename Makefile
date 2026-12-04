IMAGE ?= yubi-voice-safety:1.0.0

.PHONY: run build demo local test e2e serve bench heldout clean

## run: build the container, run the full test suite + 100k-call end-to-end evaluation (the one command)
run: build
	docker run --rm $(IMAGE)

build:
	docker build -t $(IMAGE) .

## demo: run the evaluation, then serve the dashboard on http://localhost:8080
demo: build
	docker run --rm -p 8080:8080 $(IMAGE) sh -c "node scripts/e2e.js && node src/server/index.js"

## local: same as `run` without Docker (needs Node 22)
local:
	npm ci
	npm test
	npm run e2e

test:
	npm test

e2e:
	npm run e2e

serve:
	npm start

bench:
	npm run bench

heldout:
	npm run heldout

clean:
	rm -rf node_modules data/calls.jsonl data/bench.jsonl reports/verdicts.jsonl
