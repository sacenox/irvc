.PHONY: all backend frontend desktop fmt test check

all: backend frontend

backend:
	go build -o irvc .

frontend:
	cd web && npm install && npm run build

desktop:
	cd desktop && npm install && npm run build

fmt:
	goimports -w $$(find . -name '*.go' -not -path './web/node_modules/*' -not -path './desktop/node_modules/*')
	cd web && npm run fmt && npm run lint
	if [ -d desktop/node_modules ]; then cd desktop && npm run fmt && npm run lint; fi

test:
	go test ./...
	cd web && npm run --if-present test
	if [ -d desktop/node_modules ]; then cd desktop && npm run build && npm test; fi

check:
	@unfmt="$$(gofmt -l .)"; if [ -n "$$unfmt" ]; then printf "unformatted Go files:\n%s\n" "$$unfmt" >&2; exit 1; fi
	go vet ./...
	go test -race ./...
	cd web && npx tsc -p tsconfig.app.json --noEmit && npx tsc -p tsconfig.node.json --noEmit
	cd web && npx oxlint --deny-warnings
	if [ -d desktop/node_modules ]; then cd desktop && npm run typecheck && npm run lint; fi
	python3 scripts/check_hygiene.py
